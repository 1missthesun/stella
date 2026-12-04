import { createHash } from "node:crypto";
import path from "node:path";
import {
  TOOL_RESULT_AUTHORIZED_IMAGES,
  type AuthorizedToolImage,
  type ToolContext,
  type ToolResult,
} from "@stella/runtime/kernel/tools/types.js";
import { CLOUD_HOST_STATE } from "./cloud-process-isolation.js";
import type { CodeWakeAccess } from "./code-wake-protocol.js";

/**
 * The code keeper: one long-lived process per cloud agent thread in its container. It owns the thread's `code` kernel
 * (cells, `var` bindings, background code jobs) and its shells, so they outlive the turn that started them, as they
 * do in the desktop runtime. Each turn's executor attaches over a socket, runs its `code` calls there and answers the
 * keeper's broker requests; a job or background command that ends wakes the thread through `/internal/agents/code-wake`.
 */
export const CODE_KEEPER_DIRECTORY = path.join(CLOUD_HOST_STATE, "code-keeper");

/** Full outputs of background work too long for a wake, readable by the agent's tools. */
export const CODE_KEEPER_EXIT_LOGS = "/tmp/stella-background-exits";

export {
  CODE_WAKE_PATH,
  type AgentBackgroundWork,
  type CodeWakeAccess,
  type CodeWakeRequest,
  type CodeWakeResponse,
} from "./code-wake-protocol.js";

export const codeKeeperPaths = (threadId: string) => {
  const id = createHash("sha256").update(threadId).digest("hex").slice(0, 32);
  const base = path.join(CODE_KEEPER_DIRECTORY, id);
  return {
    socket: `${base}.sock`,
    pid: `${base}.sock.pid`,
    log: `${base}.log`,
    /** What its background work is doing, rewritten on each change: a fresh keeper reports from it after a restart. */
    ledger: `${base}.ledger.json`,
    /** A ledger a fresh keeper took over and has not yet reported to its thread. */
    restart: `${base}.restart.json`,
  };
};

export type KeeperBackgroundItem = { sessionId: string; command: string; startedAt: number };

/** The thread's background work: still running, and ended but not yet told to it. */
export type KeeperBackground = {
  running: KeeperBackgroundItem[];
  ended: KeeperBackgroundItem[];
  /** The id a restart notice for this work would carry (`AgentBackgroundWork.restartEventId`). */
  restartEventId?: string;
};

/** The one id of a restart notice for the background work a keeper (by its epoch) left behind. */
export const restartEventIdFor = (threadId: string, epoch: string): string =>
  `restart-shells:${createHash("sha256").update(`${threadId}\u0000${epoch}`).digest("hex").slice(0, 48)}`;

export type SerializedKeeperImage = {
  data: string;
  mimeType: AuthorizedToolImage["mimeType"];
  sourcePath: string;
  alt?: string;
};

export type SerializedKeeperResult = {
  result?: unknown;
  details?: unknown;
  error?: string;
  images?: SerializedKeeperImage[];
};

export type CodeKeeperRequest =
  | {
      t: "attach";
      threadId: string;
      conversationId: string;
      turnId: string;
      wake?: CodeWakeAccess;
    }
  | { t: "call"; id: string; name: string; params: Record<string, unknown>; context: ToolContext }
  | { t: "abort"; id: string }
  | { t: "reply"; id: string; ok: true; value: unknown }
  | { t: "reply"; id: string; ok: false; error: string }
  | { t: "status" }
  | { t: "detach" }
  /** The thread was stopped: stop its background work. */
  | { t: "stop" };

export type CodeKeeperRpc =
  | { op: "post"; route: string; body: unknown }
  | { op: "agent-tool"; name: string; args: Record<string, unknown>; callId: string };

export type CodeKeeperEvent =
  | { t: "attached"; fresh: boolean }
  | { t: "update"; id: string; update: SerializedKeeperResult }
  | { t: "result"; id: string; result: SerializedKeeperResult }
  | ({ t: "rpc"; id: string } & CodeKeeperRpc)
  | { t: "status"; background: KeeperBackground }
  | { t: "detached"; background: KeeperBackground }
  | { t: "stopped" }
  | { t: "error"; message: string };

export type PostReply = { status: number; text: string };

export type AgentToolReply = { text: string; isError: boolean };

/** Plain data for the socket: images leave their symbol slot and come back into it on the other side. */
export const serializeKeeperResult = (result: ToolResult): SerializedKeeperResult => {
  const images = result[TOOL_RESULT_AUTHORIZED_IMAGES];
  return {
    ...(result.result !== undefined ? { result: result.result } : {}),
    ...(result.details !== undefined ? { details: result.details } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(images?.length
      ? {
          images: images.map((image) => ({
            data: Buffer.from(image.data).toString("base64"),
            mimeType: image.mimeType,
            sourcePath: image.sourcePath,
            ...(image.alt ? { alt: image.alt } : {}),
          })),
        }
      : {}),
  };
};

export const deserializeKeeperResult = (result: SerializedKeeperResult): ToolResult => ({
  ...(result.result !== undefined ? { result: result.result } : {}),
  ...(result.details !== undefined ? { details: result.details } : {}),
  ...(result.error !== undefined ? { error: result.error } : {}),
  ...(result.images?.length
    ? {
        [TOOL_RESULT_AUTHORIZED_IMAGES]: result.images.map((image) => ({
          data: new Uint8Array(Buffer.from(image.data, "base64")),
          mimeType: image.mimeType,
          sourcePath: image.sourcePath,
          ...(image.alt ? { alt: image.alt } : {}),
        })),
      }
    : {}),
});

/** Newline-delimited JSON frames on a socket. */
export const frameReader = (onFrame: (frame: unknown) => void): ((chunk: Buffer) => void) => {
  let buffered = "";
  return (chunk) => {
    buffered += chunk.toString("utf8");
    let at = buffered.indexOf("\n");
    while (at >= 0) {
      const line = buffered.slice(0, at);
      buffered = buffered.slice(at + 1);
      if (line.trim()) {
        try {
          onFrame(JSON.parse(line) as unknown);
        } catch {}
      }
      at = buffered.indexOf("\n");
    }
  };
};

const clip = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 100 ? `${line.slice(0, 100)}…` : line;
};

/** What can still wake a thread with background work, in the words the desktop uses for its wakers. */
export const backgroundWakers = (background: KeeperBackground): string[] => [
  ...background.running.map((item) => `your background command \`${clip(item.command)}\``),
  ...background.ended.map((item) => `your background command \`${clip(item.command)}\`, which just ended`),
];
