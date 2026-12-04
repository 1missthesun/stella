// This computer's device link: the engine's `p2p.*` commands (crate stella-p2p) as a P2pTransport,
// and its settings and files on this computer.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { P2pNodeEvent, P2pStatus, P2pTransport } from "@stella/contracts/p2p";
import { onEngineEvent, request } from "../../bridge";

export const p2pDataDir = () => join(process.env.STELLA_DATA_DIR || join(homedir(), ".stella"), "p2p");

export const computerName = () => {
  const name = (process.env.STELLA_P2P_NAME || hostname().replace(/\.local$/i, "")).trim();
  return name || "Computer";
};

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const settingsPath = () => join(p2pDataDir(), "settings.json");

/** Finding devices on this network: off until the person turns it on in Settings. */
export const localNetworkSetting = (): boolean => readJson(settingsPath())?.localNetwork === true;

export const saveLocalNetworkSetting = (on: boolean) => {
  mkdirSync(p2pDataDir(), { recursive: true, mode: 0o700 });
  writeFileSync(settingsPath(), `${JSON.stringify({ ...readJson(settingsPath()), localNetwork: on }, null, 2)}\n`, { mode: 0o600 });
};

/** Whether this computer has paired a device or a computer (the crate's peers.json), read without starting the link. */
export const hasPairedPeers = (): boolean => {
  const path = join(p2pDataDir(), "peers.json");
  if (!existsSync(path)) return false;
  const peers = readJson(path);
  const count = (key: string) => (Array.isArray(peers?.[key]) ? (peers[key] as unknown[]).length : 0);
  return count("devices") + count("computers") > 0;
};

type FastPending = { resolve: (value: unknown) => void; reject: (error: Error) => void };
type Listener = (event: P2pNodeEvent) => void;

const MAX_FAST_FRAME = 64 * 1024 * 1024;
const IPC_FILE = ".ipc.json";

let started: Promise<P2pStatus> | null = null;
let linkReady = false;
/** Set true on host-swap teardown so retired generations/handlers can never reopen the fast socket. */
let retired = false;
let linkEpoch = 0;

/** Single fan-out set for P2P node events arriving strictly FIFO over fd5 (`to_host::push`). */
const eventListeners = new Set<Listener>();
let stopEngineEvents: (() => void) | null = null;

const dispatchNodeEvent = (event: P2pNodeEvent) => {
  if (retired || eventListeners.size === 0) return;
  if (eventListeners.size === 1) {
    const only = eventListeners.values().next().value!;
    try { only(event); } catch {}
    return;
  }
  for (const listener of [...eventListeners]) {
    try { listener(event); } catch {}
  }
};

const ensureEngineEventPump = () => {
  if (stopEngineEvents || retired) return;
  stopEngineEvents = onEngineEvent("p2p", (raw) => {
    const { t: _t, ...event } = raw;
    dispatchNodeEvent(event as P2pNodeEvent);
  });
};

// Direct authenticated loopback TCP channel to engine/src/p2p.rs for commands & replies.
// Credentials live in an owner-only (0600) file inside p2pDataDir (never in generic engine replies).
// Events always stay on the single FIFO fd5 stream (`to_host::push`), avoiding handoff reordering/loss.
let fastSocket: Socket | null = null;
let fastReady = false;
/** The engine said its socket also takes bulk reads (`ready {bulk: 1}`); older engines don't. */
let fastBulk = false;
let fastNextRid = 1;
const fastPending = new Map<number, FastPending>();

const encodeFastFrame = (payload: unknown): Buffer => {
  const json = JSON.stringify(payload);
  const byteLen = Buffer.byteLength(json, "utf8");
  const frame = Buffer.allocUnsafe(4 + byteLen);
  frame.writeUInt32BE(byteLen, 0);
  frame.write(json, 4, byteLen, "utf8");
  return frame;
};

const rejectAllFastPending = (message: string) => {
  if (fastPending.size === 0) return;
  const err = new Error(message);
  for (const entry of fastPending.values()) entry.reject(err);
  fastPending.clear();
};

const readIpcCredentials = (): { port: number; token: string } | null => {
  const parsed = readJson(join(p2pDataDir(), IPC_FILE));
  if (!parsed) return null;
  const port = parsed.port;
  const token = parsed.token;
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (typeof token !== "string" || token.length < 32) return null;
  return { port, token };
};

const openFastChannel = (port: number, token: string, epoch: number): Promise<boolean> =>
  new Promise<boolean>((resolve) => {
    if (retired || epoch !== linkEpoch) return resolve(false);
    disposeFastSocket("The device link reconnected.");
    const sock = connect({ host: "127.0.0.1", port });
    sock.setNoDelay(true);
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      sock.destroy();
      finish(false);
    }, 2_000);
    if (typeof timer.unref === "function") timer.unref();

    const chunks: Buffer[] = [];
    let totalBytes = 0;

    const handleFrame = (buf: Buffer) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(buf.toString("utf8")) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.t === "ready") {
        if (fastSocket === sock && !retired && epoch === linkEpoch) {
          fastReady = true;
          fastBulk = msg.bulk === 1;
          finish(true);
        } else {
          sock.destroy();
          finish(false);
        }
        return;
      }
      if (msg.t === "reply" && typeof msg.rid === "number") {
        const entry = fastPending.get(msg.rid);
        if (!entry) return;
        fastPending.delete(msg.rid);
        if (msg.ok) entry.resolve(msg.value);
        else entry.reject(new Error(typeof msg.error === "string" ? msg.error : "engine p2p command failed"));
      }
    };

    const drain = () => {
      while (totalBytes >= 4) {
        let frameLen: number;
        const head = chunks[0]!;
        if (head.length >= 4) {
          frameLen = head.readUInt32BE(0);
        } else {
          const merged = Buffer.concat(chunks, totalBytes);
          chunks.length = 0;
          chunks.push(merged);
          frameLen = merged.readUInt32BE(0);
        }
        if (frameLen > MAX_FAST_FRAME) {
          sock.destroy();
          return;
        }
        const need = 4 + frameLen;
        if (totalBytes < need) return;

        let frameBuf: Buffer;
        if (chunks[0]!.length >= need) {
          const first = chunks[0]!;
          frameBuf = first.subarray(4, need);
          if (first.length === need) chunks.shift();
          else chunks[0] = first.subarray(need);
        } else {
          const merged = Buffer.concat(chunks, totalBytes);
          frameBuf = merged.subarray(4, need);
          chunks.length = 0;
          if (merged.length > need) chunks.push(merged.subarray(need));
        }
        totalBytes -= need;
        handleFrame(frameBuf);
      }
    };

    fastSocket = sock;
    sock.on("connect", () => {
      if (retired || epoch !== linkEpoch) {
        sock.destroy();
        finish(false);
        return;
      }
      sock.write(encodeFastFrame({ token }));
    });
    sock.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      totalBytes += chunk.length;
      drain();
    });
    const onDown = () => {
      if (fastSocket === sock) {
        fastSocket = null;
        fastReady = false;
  fastBulk = false;
        rejectAllFastPending("The device link channel closed.");
      }
      finish(false);
    };
    sock.on("error", onDown);
    sock.on("close", onDown);
  });

const disposeFastSocket = (reason: string) => {
  const sock = fastSocket;
  fastSocket = null;
  fastReady = false;
  fastBulk = false;
  if (sock) {
    try { sock.destroy(); } catch {}
  }
  rejectAllFastPending(reason);
};

/** Marks this generation active when `startP2p` boots (safe if restarted in the same module). */
export const activateFastLink = () => {
  retired = false;
  linkEpoch += 1;
};

/** Tears down this generation's fast loopback channel and prevents retired handlers from reopening it. */
export const disposeFastLink = () => {
  retired = true;
  linkEpoch += 1;
  disposeFastSocket("The device link restarted for an update.");
  try { stopEngineEvents?.(); } catch {}
  stopEngineEvents = null;
  eventListeners.clear();
  started = null;
  linkReady = false;
};

const fastCommand = <T>(name: string, args: Record<string, unknown>, epoch: number): Promise<T> => {
  if (retired || epoch !== linkEpoch) {
    return Promise.reject(new Error("The device link stopped."));
  }
  const sock = fastSocket;
  if (!sock || !fastReady || sock.destroyed) {
    return request<T>(`p2p.${name}`, args);
  }
  const rid = fastNextRid++;
  return new Promise<T>((resolve, reject) => {
    fastPending.set(rid, { resolve: resolve as (v: unknown) => void, reject });
    try {
      sock.write(encodeFastFrame({ rid, cmd: name, args }));
    } catch (error) {
      fastPending.delete(rid);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
};

/** The engine's loopback socket and its token, while the link runs: what a bulk read (./bulk.ts) connects with. */
export const fastCredentials = (): { port: number; token: string } | null =>
  linkReady && !retired && fastReady && fastBulk ? readIpcCredentials() : null;

/** Whether the link is running (or starting); nothing starts it but pairing, a paired peer or the setting. */
export const linkStarted = () => started !== null && !retired;

export const engineTransport: P2pTransport = {
  command: <T>(name: string, args: Record<string, unknown> = {}) => {
    if (retired) return Promise.reject(new Error("The device link stopped."));
    const epoch = linkEpoch;
    if (linkReady) return fastCommand<T>(name, args, epoch);
    return startLink().then(() => fastCommand<T>(name, args, epoch));
  },
  on: (listener) => {
    if (retired) return () => {};
    ensureEngineEventPump();
    eventListeners.add(listener);
    return () => {
      eventListeners.delete(listener);
      if (eventListeners.size === 0 && stopEngineEvents) {
        stopEngineEvents();
        stopEngineEvents = null;
      }
    };
  },
};

export const startLink = (): Promise<P2pStatus> => {
  if (retired) return Promise.reject(new Error("The device link stopped."));
  const epoch = linkEpoch;
  return (started ??= request<P2pStatus>("p2p.start", {
    dataDir: p2pDataDir(),
    name: computerName(),
    platform: process.platform,
    localNetwork: localNetworkSetting(),
    relay: process.env.STELLA_P2P_RELAY || "default",
    rendezvous: process.env.STELLA_P2P_RENDEZVOUS || "default",
  })
    .then(async (status) => {
      if (retired || epoch !== linkEpoch) {
        throw new Error("The device link stopped.");
      }
      const creds = readIpcCredentials();
      if (creds) {
        await openFastChannel(creds.port, creds.token, epoch);
      }
      if (retired || epoch !== linkEpoch) {
        disposeFastSocket("The device link stopped.");
        throw new Error("The device link stopped.");
      }
      linkReady = true;
      return status;
    })
    .catch((error: unknown) => {
      if (epoch === linkEpoch) {
        started = null;
        linkReady = false;
      }
      throw error;
    }));
};

export { createPeerStore, type PeerStore } from "@stella/contracts/p2p-device";
