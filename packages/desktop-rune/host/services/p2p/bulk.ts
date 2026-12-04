// `stella/bulk/1` on this device: a file of a paired computer read as raw bytes over connections of
// their own (crate stella-p2p, src/bulk.rs), instead of 512 KiB base64 chunks through `request`.
// The computer still decides what this device may read: `file.open` (the same checks as
// `file.read`) answers with a ticket for exactly that file, at that version. A copy then lands in a
// file straight from the engine (`bulk.fetch`); a stream (a Drive URL's response) comes in order
// over its own loopback socket to the engine, never through JSON or the UI.
//
// Anything short of that (a computer or engine from before it, a relayed link, a ticket refused)
// answers null here, and the caller keeps its chunked reads; a stream that breaks off part way
// resumes on the chunked reads from the byte it reached.

import { connect } from "node:net";
import type { P2pComputer } from "@stella/contracts/p2p";
import { engineTransport, fastCredentials } from "./link";

export type BulkTicket = { ticket: string; size: number; mimeType?: string; version?: string };
export type BulkTarget = { path: string } | { drive: string; version: string };

const FRAME_MAX = 64 * 1024;

/** Bulk only carries direct links: over a relay the relay is the bottleneck, and chunked reads stay. */
export const directLink = (computer: P2pComputer | undefined): boolean =>
  computer?.link.state === "online" && computer.link.path?.kind === "direct" && !computer.update;

/** Computers that refused `file.open` (from before it), and when: asked again only after a while. */
const refused = new Map<string, number>();
const REFUSED_FOR_MS = 60_000;

/** A ticket for `target` on `computerId`, or null when either side can't read it this way. */
export const openBulk = async (computerId: string, target: BulkTarget): Promise<BulkTicket | null> => {
  const at = refused.get(computerId);
  if (at !== undefined && Date.now() - at < REFUSED_FOR_MS) return null;
  try {
    const ticket = await engineTransport.command<BulkTicket>("request", {
      id: computerId,
      body: { m: "file.open", ...target },
      timeoutMs: 15_000,
    });
    if (!ticket || typeof ticket.ticket !== "string" || !/^[0-9a-f]{32}$/.test(ticket.ticket) || !Number.isSafeInteger(ticket.size) || ticket.size < 0) return null;
    // A Drive read is pinned to one version: a ticket for any other is no use.
    if ("drive" in target && ticket.version !== target.version) return null;
    return ticket;
  } catch (error) {
    // A computer from before `file.open` answers the method as unknown; a refused file is just that file.
    if (/unknown|isn't a request|not supported|newer/i.test(error instanceof Error ? error.message : String(error))) {
      refused.set(computerId, Date.now());
      if (refused.size > 64) refused.delete(refused.keys().next().value!);
    }
    return null;
  }
};

/** The ticket's whole file into `dest` (created by the engine, owner-only). Throws when it didn't arrive whole. */
export const bulkToFile = async (computerId: string, ticket: BulkTicket, dest: string): Promise<void> => {
  const done = await engineTransport.command<{ bytes: number; size: number }>("bulk.fetch", {
    id: computerId,
    ticket: ticket.ticket,
    size: ticket.size,
    dest,
  });
  if (done.size !== ticket.size || done.bytes !== ticket.size) throw new Error("That file changed on the computer while it was being read.");
};

/**
 * `[start, end]` of the ticket's file, in order: chunks as they arrive, null when the engine won't
 * read it this way (before any byte). Throws part way when the read broke off: `received()` says
 * how many bytes came whole before that.
 */
export const bulkStream = async (
  computerId: string,
  ticket: BulkTicket,
  start: number,
  end: number,
): Promise<{ chunks: AsyncIterable<Uint8Array>; received: () => number; close: () => void } | null> => {
  const creds = fastCredentials();
  if (!creds) return null;
  const length = end + 1 - start;
  const socket = connect({ host: "127.0.0.1", port: creds.port });
  socket.setNoDelay(true);
  const auth = Buffer.from(JSON.stringify({ token: creds.token, bulk: { id: computerId, ticket: ticket.ticket, offset: start, length } }));
  const head = Buffer.allocUnsafe(4);
  head.writeUInt32BE(auth.length, 0);
  socket.write(Buffer.concat([head, auth]));
  const iterator = socket[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  // The engine's answer: one length-prefixed JSON frame.
  let pending: Buffer = Buffer.alloc(0);
  try {
    while (pending.length < 4 || pending.length < 4 + pending.readUInt32BE(0)) {
      if (pending.length >= 4 && pending.readUInt32BE(0) > FRAME_MAX) throw new Error("bad frame");
      const next = await iterator.next();
      if (next.done) throw new Error("closed");
      pending = pending.length ? Buffer.concat([pending, next.value]) : next.value;
    }
  } catch {
    socket.destroy();
    return null;
  }
  const frameLen = pending.readUInt32BE(0);
  let answer: { ok?: boolean; size?: number; length?: number };
  try {
    answer = JSON.parse(pending.subarray(4, 4 + frameLen).toString("utf8")) as typeof answer;
  } catch {
    socket.destroy();
    return null;
  }
  if (!answer.ok || answer.size !== ticket.size || answer.length !== length) {
    socket.destroy();
    return null;
  }
  let got = 0;
  const first = pending.subarray(4 + frameLen);
  async function* chunks(): AsyncGenerator<Uint8Array> {
    try {
      if (first.length) {
        const take = first.subarray(0, length - got);
        got += take.length;
        yield take;
      }
      while (got < length) {
        const next = await iterator.next();
        if (next.done) break;
        const take = next.value.subarray(0, length - got);
        got += take.length;
        yield take;
      }
      if (got < length) throw new Error("That file stopped coming before its end.");
    } finally {
      socket.destroy();
    }
  }
  return { chunks: chunks(), received: () => got, close: () => socket.destroy() };
};
