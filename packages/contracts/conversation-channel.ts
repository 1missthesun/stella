// One conversation stream over any transport. The cloud serves it on a WebSocket to the conversation's
// hub; a computer serves its own chats' journals over the device link with `serveJournalChannel`, the
// same frames from the same kind of journal, so ConversationSocket and everything above it is shared.

import type { AgentActivityEntry } from "./conversation-agent-activity.js";
import {
  BACKFILL_BATCH_RECORDS,
  INITIAL_WINDOW_RECORDS,
  MAX_RESUME_RECORDS,
  PROTOCOL_VERSION,
  type JournalRecord,
  type LiveTurnSnapshot,
  type ServerFrame,
} from "./conversation-protocol.js";

export const CHANNEL_CONNECTING = 0;
export const CHANNEL_OPEN = 1;
export const CHANNEL_CLOSED = 3;

/** What ConversationSocket needs of a WebSocket. A browser or React Native WebSocket is one. */
export type ConversationChannel = {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code: number }) => void) | null;
};

export type ConversationChannelRequest = {
  conversationId: string;
  /** The last seq the client holds, or null for the newest window. */
  since: number | null;
  epoch: number | null;
};

export type ConversationChannelOpener = (request: ConversationChannelRequest) => ConversationChannel;

export type JournalHubHead = {
  epoch: number;
  headSeq: number;
  floorSeq: number;
  title: string;
  activity: "idle" | "running";
  live: LiveTurnSnapshot | null;
  agents: AgentActivityEntry[];
};

/** A conversation's journal as its hub reads it. */
export type JournalHubSource = {
  head(): Promise<JournalHubHead>;
  /** Records with fromSeq <= seq <= toSeq, oldest first, at most `limit`. */
  range(fromSeq: number, toSeq: number, limit: number): Promise<JournalRecord[]>;
  cancel(turnId: string): Promise<void>;
};

/** Never expires: a paired device holds no sign-in to refresh. */
const NO_AUTH_EXPIRY_MS = 100 * 365 * 24 * 60 * 60_000;
const MAX_CATCH_UP_RECORDS = 2_000;

/**
 * One device's open conversation stream, served from a journal: the hub's `ready`, the records since
 * the client's cursor, history pages and stops, then live records and tool frames as they come.
 */
export function serveJournalChannel(
  source: JournalHubSource,
  request: ConversationChannelRequest,
  send: (frame: ServerFrame) => void,
) {
  let delivered = -1;
  let opened = false;
  const queued: JournalRecord[] = [];
  let closed = false;

  const deliver = (record: JournalRecord) => {
    // A record past a missed one goes out anyway: the client buffers it and asks for what's between.
    if (closed || record.seq <= delivered) return;
    delivered = record.seq;
    send({ type: "record", ...record });
  };

  const open = async () => {
    const head = await source.head();
    const newest = async () =>
      head.headSeq < 0 ? [] : await source.range(Math.max(head.floorSeq, head.headSeq - INITIAL_WINDOW_RECORDS + 1), head.headSeq, INITIAL_WINDOW_RECORDS);
    let reset: "epoch" | "window" | null = null;
    let records: JournalRecord[];
    const since = request.since;
    if (since === null || since < -1) records = await newest();
    else if (request.epoch !== null && request.epoch !== head.epoch) {
      reset = "epoch";
      records = await newest();
    } else if (since > head.headSeq) {
      reset = "epoch";
      records = await newest();
    } else if (since + 1 < head.floorSeq || head.headSeq - since > MAX_CATCH_UP_RECORDS) {
      reset = "window";
      records = await newest();
    } else if (since >= head.headSeq) records = [];
    else records = await source.range(since + 1, head.headSeq, MAX_RESUME_RECORDS);
    if (closed) return;
    const now = Date.now();
    send({
      type: "ready",
      protocol: PROTOCOL_VERSION,
      conversationId: request.conversationId,
      epoch: head.epoch,
      headSeq: head.headSeq,
      windowStartSeq: records[0]?.seq ?? head.headSeq + 1,
      floorSeq: head.floorSeq,
      title: head.title,
      activity: head.activity,
      authExpiresAtMs: now + NO_AUTH_EXPIRY_MS,
      serverTimeMs: now,
      live: head.live,
      agents: head.agents,
    });
    if (reset) send({ type: "reset", reason: reset });
    delivered = since !== null && !reset && since >= 0 ? since : (records[0]?.seq ?? head.headSeq + 1) - 1;
    for (const record of records) deliver(record);
    opened = true;
    for (const record of queued.splice(0)) deliver(record);
  };

  const backfill = async (frame: { requestId?: unknown; fromSeq?: unknown; toSeq?: unknown }) => {
    const requestId = typeof frame.requestId === "string" ? frame.requestId.slice(0, 64) : "";
    const fromRaw = Number(frame.fromSeq);
    const toRaw = Number(frame.toSeq);
    if (!requestId || !Number.isInteger(fromRaw) || !Number.isInteger(toRaw)) return;
    const head = await source.head();
    const from = Math.max(head.floorSeq, fromRaw);
    const to = Math.min(toRaw, head.headSeq);
    const records = from > to ? [] : await source.range(from, to, BACKFILL_BATCH_RECORDS);
    const last = records.at(-1)?.seq ?? to;
    send({ type: "backfill", requestId, fromSeq: from, toSeq: last, complete: from > to || last >= to, records });
  };

  return {
    ready: open(),
    /** A frame the device sent: a history page or a stop. */
    async receive(data: string) {
      if (data === "ping") return;
      let frame: { type?: unknown; turnId?: unknown; requestId?: unknown; fromSeq?: unknown; toSeq?: unknown };
      try {
        frame = JSON.parse(data) as typeof frame;
      } catch {
        return;
      }
      if (frame.type === "backfill") await backfill(frame);
      else if (frame.type === "cancel" && typeof frame.turnId === "string") {
        await source.cancel(frame.turnId.slice(0, 128)).catch(() =>
          send({ type: "error", code: "cancel_failed", message: "Stella couldn't stop that. Try again.", retryable: true }),
        );
      }
    },
    /** Records the journal just took, in seq order. */
    records(records: readonly JournalRecord[]) {
      for (const record of records) {
        if (opened) deliver(record);
        else queued.push(record);
      }
    },
    frame(frame: Extract<ServerFrame, { type: "tool" | "agents" | "hold" }>) {
      if (opened && !closed) send(frame);
    },
    close() {
      closed = true;
    },
  };
}

export type JournalChannelSession = ReturnType<typeof serveJournalChannel>;
