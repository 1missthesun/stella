// The computer's side of the device link: a paired device reads this computer's chats the way the
// cloud serves them (the conversation protocol's frames, from this computer's journal of each chat),
// sends into them the way it starts a cloud turn, and moves files in chunks. Only private (`local_`)
// chats are reachable. While no one is signed in here, devices also reach this computer's own store
// (views, their data and storage) with the account backend's calls and live views.

import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { attachmentContentType } from "@stella/contracts/attachment-content-type";
import { PAGE_PREVIEW_SHAPES, type PagePreviewShape } from "@stella/contracts/page-preview";
import { serveJournalChannel, type JournalChannelSession, type JournalHubHead } from "@stella/contracts/conversation-channel";
import type { JournalRecord, ServerFrame } from "@stella/contracts/conversation-protocol";
import type { PiChatEventsPayload, PiChatRequest, PiJournalRequest } from "@stella/contracts/pi-chat";
import { NEEDS_ACCOUNT, type BackendError, type RpcResponse } from "@stella/contracts/backend/protocol";
import {
  P2P_FILE_CHUNK,
  P2P_PROTOCOL_VERSION,
  isRemoteConversationId,
  peerTag,
  type P2pEvent,
  type P2pHello,
  type P2pLiveFrame,
  type P2pRequest,
  type P2pTransport,
  type P2pTurnStarted,
} from "@stella/contracts/p2p";

export type ComputerDeps = {
  name(): string;
  platform: string;
  /** Runs a chat request on this computer's runtime. */
  piChat(request: PiChatRequest | PiJournalRequest): Promise<unknown>;
  onPiChatEvents(listener: (payload: PiChatEventsPayload) => void): () => void;
  /** Fires when the runtime (re)starts. */
  onRuntimeReady(listener: () => void): () => void;
  conversationId(): Promise<string | null>;
  /** Whether an account is signed in here, from what this computer has stored. */
  signedIn(): boolean;
  /** Fires when someone may have signed in or out here. */
  onAccountChange(listener: () => void): () => void;
  /** Where files devices sent end up, one folder per device; only whole files are ever here. */
  inboxDir: string;
  /** Where files still arriving are written (`<id>.part`), on the same disk as the inbox; nothing else is kept here, so whatever is left at start is an upload cut short. */
  stagingDir: string;
  /** This computer's own store (services/local-owner), served while no one is signed in here. */
  owner?: {
    call(name: string, args: unknown): Promise<RpcResponse>;
    watch(view: string, args: unknown, send: (frame: P2pLiveFrame) => void): () => void;
    /** Where a file of this computer's own Drive is on disk, by its Drive path (or that page's preview). */
    driveFile(path: string, preview?: PagePreviewShape): Promise<{ path: string; contentType: string } | null>;
  };
};

/** The computer went away from under the stream (its runtime restarted): the device opens it again. */
const CLOSE_RESTART = 1012;
const MAX_CHANNELS_PER_DEVICE = 16;
const MAX_LIVE_PER_DEVICE = 256;

const reachable = (id: unknown): id is string =>
  typeof id === "string" && id.startsWith("local_") && !isRemoteConversationId(id);

const safeName = (name: string) => basename(name).replace(/[^\w.\- ()]+/g, "_").slice(0, 120) || "file";

type Channel = { device: string; ch: string; conversationId: string; session: JournalChannelSession };

/** Signed in here, this computer's data is the account's: a device reaches it through the account. */
const ACCOUNT_OWNS: BackendError = {
  code: "FORBIDDEN",
  message: "This computer keeps its data in its Stella account.",
  retryable: false,
  reason: NEEDS_ACCOUNT,
};

export function serveDevices(transport: P2pTransport, deps: ComputerDeps) {
  const channels = new Map<string, Channel>();
  /** Files arriving, by device and upload id; each is written to `staging` until its last chunk, then moved to `path` in the inbox. */
  const uploads = new Map<string, { device: string; path: string; staging: string; size: number }>();
  /** Files that arrived whole and no turn has taken yet, and the device that sent each. */
  const arrived = new Map<string, string>();
  /** Live views devices watch on this computer's store, by device and the device's id for each. */
  const lives = new Map<string, { device: string; id: string; stop: () => void }>();

  const inboxOf = (device: string) => join(deps.inboxDir, peerTag(device));
  const key = (device: string, ch: string) => `${device}\0${ch}`;

  const emit = (device: string, body: P2pEvent) => void transport.command("emit", { id: device, body }).catch(() => undefined);

  const closeChannel = (channel: Channel, code?: number) => {
    channel.session.close();
    void deps
      .piChat({ op: "journal.watch", conversationId: channel.conversationId, watcher: key(channel.device, channel.ch), on: false })
      .catch(() => undefined);
    channels.delete(key(channel.device, channel.ch));
    if (code !== undefined) emit(channel.device, { t: "conv.closed", ch: channel.ch, code });
  };

  const channelsOf = (device: string) => [...channels.values()].filter((channel) => channel.device === device);

  const stopLive = (device: string, id: string) => {
    const live = lives.get(key(device, id));
    if (!live) return;
    lives.delete(key(device, id));
    live.stop();
  };
  const stopLives = (device?: string) => {
    for (const [liveKey, live] of [...lives]) {
      if (device !== undefined && live.device !== device) continue;
      lives.delete(liveKey);
      live.stop();
    }
  };

  /** Signed in here or not, failing closed: an error counts as signed in. */
  const signedIn = (): boolean => {
    try {
      return deps.signedIn();
    } catch {
      return true;
    }
  };
  const ownerOpen = (): boolean => Boolean(deps.owner) && !signedIn();

  /** Someone signed in here: the store's live views close, and their devices hear why. */
  const closeOwnerLives = () => {
    for (const [liveKey, live] of [...lives]) {
      lives.delete(liveKey);
      live.stop();
      emit(live.device, { t: "live", id: live.id, frame: { t: "error", error: ACCOUNT_OWNS } });
    }
  };

  const watchLive = (device: string, body: Extract<P2pRequest, { m: "live.sub" }>) => {
    if (typeof body.id !== "string" || !/^[\w-]{1,64}$/.test(body.id) || typeof body.view !== "string") throw new Error("Bad live view.");
    stopLive(device, body.id);
    const send = (frame: P2pLiveFrame) => emit(device, { t: "live", id: body.id, frame });
    if (!ownerOpen()) {
      send({ t: "error", error: ACCOUNT_OWNS });
      return null;
    }
    if ([...lives.values()].filter((live) => live.device === device).length >= MAX_LIVE_PER_DEVICE) throw new Error("Too many live views.");
    const entry = { device, id: body.id, stop: () => undefined as void };
    lives.set(key(device, body.id), entry);
    entry.stop = deps.owner!.watch(body.view, body.args ?? {}, (frame) => {
      if (lives.get(key(device, body.id)) !== entry) return;
      if (ownerOpen()) send(frame);
      else closeOwnerLives();
    });
    return null;
  };

  const removeFile = (path: string) => void rm(path, { force: true }).catch(() => undefined);

  /** What a device was sending when it went away, and what it sent that no turn took, goes: it sends again when it's back. */
  const dropUploads = (device: string) => {
    for (const [uploadKey, upload] of [...uploads]) {
      if (upload.device !== device) continue;
      uploads.delete(uploadKey);
      removeFile(upload.staging);
    }
    for (const [path, from] of [...arrived]) {
      if (from !== device) continue;
      arrived.delete(path);
      removeFile(path);
    }
  };

  const readable = async (device: string, path: string): Promise<string | null> => {
    const real = await realpath(path).catch(() => null);
    if (!real) return null;
    const inbox = await realpath(inboxOf(device)).catch(() => inboxOf(device));
    if (real.startsWith(inbox + sep)) return real;
    for (const conversationId of new Set(channelsOf(device).map((channel) => channel.conversationId))) {
      const files = (await deps.piChat({ op: "files", conversationId }).catch(() => null)) as { paths?: string[] } | null;
      for (const listed of files?.paths ?? []) {
        if (listed === path || (await realpath(listed).catch(() => null)) === real) return real;
      }
    }
    return null;
  };

  const openChannel = (device: string, body: Extract<P2pRequest, { m: "conv.open" }>) => {
    if (typeof body.ch !== "string" || !/^[\w-]{1,64}$/.test(body.ch)) throw new Error("Bad channel.");
    if (!reachable(body.conversationId)) throw new Error("Only this computer's private chats are reachable.");
    const known = channels.get(key(device, body.ch));
    if (known) closeChannel(known);
    if (channelsOf(device).length >= MAX_CHANNELS_PER_DEVICE) throw new Error("Too many open chats.");
    const conversationId = body.conversationId;
    const watcher = key(device, body.ch);
    // The chat's journal changes reach this computer's host only while a device has it open.
    const watching = deps.piChat({ op: "journal.watch", conversationId, watcher, on: true });
    const session = serveJournalChannel(
      {
        head: async () => {
          await watching;
          return (await deps.piChat({ op: "journal.head", conversationId })) as JournalHubHead;
        },
        range: async (fromSeq, toSeq, limit) =>
          (await deps.piChat({ op: "journal.range", conversationId, fromSeq, toSeq, limit })) as JournalRecord[],
        cancel: async (turnId) => void (await deps.piChat({ op: "journal.cancel", conversationId, turnId })),
      },
      {
        conversationId,
        since: typeof body.since === "number" && Number.isSafeInteger(body.since) ? body.since : null,
        epoch: typeof body.epoch === "number" && Number.isSafeInteger(body.epoch) ? body.epoch : null,
      },
      (frame: ServerFrame) => emit(device, { t: "conv", ch: body.ch, frame: JSON.stringify(frame) }),
    );
    const channel: Channel = { device, ch: body.ch, conversationId, session };
    channels.set(key(device, body.ch), channel);
    session.ready.catch(() => {
      if (channels.get(key(device, body.ch)) === channel) closeChannel(channel, CLOSE_RESTART);
    });
    return { ok: true };
  };

  const startTurn = async (device: string, body: Extract<P2pRequest, { m: "turn.start" }>): Promise<P2pTurnStarted> => {
    if (!reachable(body.conversationId)) throw new Error("Only this computer's private chats are reachable.");
    const turn = body.turn;
    // The files this turn takes are the chat's now (it reads them where they are), so they stay.
    const taken = (turn.attachments ?? []).map((file) => file.path).filter((path) => arrived.get(path) === device);
    for (const path of taken) arrived.delete(path);
    const inbox = await realpath(inboxOf(device)).catch(() => inboxOf(device));
    const attachments = await Promise.all(
      (turn.attachments ?? []).map(async (file) => {
        const real = await realpath(file.path).catch(() => null);
        // A device names only the files it sent here itself.
        if (!real || !real.startsWith(inbox + sep)) throw new Error("That attachment didn't arrive here.");
        const mimeType = attachmentContentType({ declared: file.mimeType, name: file.name });
        return {
          url: real,
          path: real,
          name: file.name,
          mimeType,
          kind: mimeType.startsWith("image/") ? "image" : "file",
          size: (await stat(real)).size,
        };
      }),
    );
    const started = (await deps
      .piChat({
        op: "journal.turn",
        conversationId: body.conversationId,
        clientMsgId: turn.clientMsgId,
        prompt: typeof turn.prompt === "string" ? turn.prompt : "",
        ...(attachments.length ? { attachments } : {}),
        ...(turn.context ? { context: turn.context } : {}),
        ...(turn.locale ? { locale: turn.locale } : {}),
        ...(turn.timezone ? { timezone: turn.timezone } : {}),
      })
      .catch(async (error: unknown) => {
        // Not taken: the files go unless the chat kept the message after all (or can't say, when they stay).
        const kept = (await deps
          .piChat({ op: "journaled", conversationId: body.conversationId, requestId: turn.clientMsgId })
          .catch(() => ({ journaled: true }))) as { journaled?: boolean };
        if (!kept.journaled) for (const path of taken) removeFile(path);
        throw error;
      })) as P2pTurnStarted;
    // Offered again: the chat already holds this message with the files it came with the first time.
    if (started.replayed) for (const path of taken) removeFile(path);
    return started;
  };

  const handle = async (device: string, body: P2pRequest): Promise<unknown> => {
    // Devices from before the link's chats moved to conv.* and turn.* (version 1) show this as is.
    const method: unknown = (body as { m?: unknown } | null)?.m;
    if (method === "pi" || method === "localChat") {
      throw new Error("This computer's Stella is newer. Update Stella on this device to use it.");
    }
    switch (body?.m) {
      case "hello": {
        const hello: P2pHello = {
          v: P2P_PROTOCOL_VERSION,
          name: deps.name(),
          platform: deps.platform,
          conversationId: await deps.conversationId().catch(() => null),
          signedIn: signedIn(),
          ...(deps.owner ? { owner: true } : {}),
        };
        return hello;
      }
      case "conv.open":
        return openChannel(device, body);
      case "conv.send": {
        const channel = channels.get(key(device, body.ch));
        if (!channel) throw new Error("That chat isn't open.");
        await channel.session.receive(typeof body.data === "string" ? body.data : "");
        return null;
      }
      case "conv.close": {
        const channel = channels.get(key(device, body.ch));
        if (channel) closeChannel(channel);
        return null;
      }
      case "turn.start":
        return await startTurn(device, body);
      case "file.read": {
        let path: string | null = null;
        let mimeType: string | null = null;
        if ("drive" in body) {
          if (typeof body.drive !== "string" || !ownerOpen()) throw new Error("That file isn't in this computer's Drive.");
          const preview = PAGE_PREVIEW_SHAPES.find((shape) => shape === body.preview);
          if (body.preview !== undefined && !preview) throw new Error("That isn't a page preview.");
          const file = await deps.owner!.driveFile(body.drive, preview);
          if (!file) throw new Error("That file isn't in this computer's Drive.");
          path = file.path;
          mimeType = file.contentType;
        } else if (typeof body.path === "string") {
          path = await readable(device, body.path);
        }
        if (!path) throw new Error("That file isn't shared with this device.");
        const length = Math.max(0, Math.min(P2P_FILE_CHUNK, Math.floor(body.length) || P2P_FILE_CHUNK));
        const offset = Math.max(0, Math.floor(body.offset) || 0);
        const { size } = await stat(path);
        const file = await open(path, "r");
        try {
          const chunk = Buffer.alloc(Math.min(length, Math.max(0, size - offset)));
          const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
          return {
            data: chunk.subarray(0, bytesRead).toString("base64"),
            size,
            offset,
            done: offset + bytesRead >= size,
            mimeType: mimeType ?? attachmentContentType({ name: path }),
          };
        } finally {
          await file.close();
        }
      }
      case "file.put": {
        if (typeof body.upload !== "string" || !/^[\w-]{8,64}$/.test(body.upload)) throw new Error("Bad upload.");
        const uploadKey = `${device}:${body.upload}`;
        const data = Buffer.from(typeof body.data === "string" ? body.data : "", "base64");
        if (data.length > P2P_FILE_CHUNK * 2) throw new Error("Upload chunk too large.");
        let upload = uploads.get(uploadKey);
        if (!upload || body.offset === 0) {
          if (upload) removeFile(upload.staging);
          const id = randomUUID();
          await mkdir(deps.stagingDir, { recursive: true, mode: 0o700 });
          upload = { device, path: join(inboxOf(device), `${id.slice(0, 8)}-${safeName(body.name)}`), staging: join(deps.stagingDir, `${id}.part`), size: 0 };
          uploads.set(uploadKey, upload);
          await (await open(upload.staging, "w", 0o600)).close();
        }
        if (body.offset !== upload.size) throw new Error("Upload out of order.");
        const file = await open(upload.staging, "a");
        try {
          await file.write(data);
        } finally {
          await file.close();
        }
        upload.size += data.length;
        if (!body.done) return { received: upload.size };
        uploads.delete(uploadKey);
        await mkdir(inboxOf(device), { recursive: true, mode: 0o700 });
        await rename(upload.staging, upload.path);
        arrived.set(upload.path, device);
        return { path: upload.path };
      }
      case "rpc": {
        if (typeof body.name !== "string" || !body.name) throw new Error("Bad call.");
        if (!ownerOpen()) return { ok: false, error: ACCOUNT_OWNS } satisfies RpcResponse;
        return await deps.owner!.call(body.name, body.args ?? {});
      }
      case "live.sub":
        return watchLive(device, body);
      case "live.unsub":
        stopLive(device, typeof body.id === "string" ? body.id : "");
        return null;
      default:
        throw new Error("Unknown request.");
    }
  };

  const unsubscribe = [
    transport.on((event) => {
      if (event.kind === "request") {
        void handle(event.from, event.body as P2pRequest).then(
          (body) => transport.command("respond", { req: event.req, ok: true, body: body ?? null }),
          (error: unknown) =>
            transport.command("respond", { req: event.req, ok: false, error: error instanceof Error ? error.message : String(error) }),
        ).catch(() => undefined);
      } else if (event.kind === "device" && (event.state === "disconnected" || event.state === "revoked")) {
        for (const channel of channelsOf(event.id)) closeChannel(channel);
        stopLives(event.id);
        dropUploads(event.id);
      }
    }),
    deps.onAccountChange(() => {
      if (!ownerOpen()) closeOwnerLives();
    }),
    deps.onPiChatEvents((payload) => {
      for (const journal of payload.events) {
        if (journal.type !== "journal") continue;
        for (const channel of channels.values()) {
          if (channel.conversationId !== payload.conversationId) continue;
          if (journal.records) channel.session.records(journal.records);
          if (journal.frame) channel.session.frame(journal.frame);
        }
      }
    }),
    deps.onRuntimeReady(() => {
      for (const channel of [...channels.values()]) closeChannel(channel, CLOSE_RESTART);
    }),
  ];

  // Uploads cut short before this computer last stopped: the staging folder holds nothing else. The
  // inbox is never swept: its files are whole, whatever they are named.
  void readdir(deps.stagingDir)
    .then((names) => {
      const arriving = new Set([...uploads.values()].map((upload) => upload.staging));
      for (const name of names) {
        const path = join(deps.stagingDir, name);
        if (!arriving.has(path)) removeFile(path);
      }
    })
    .catch(() => undefined);

  return () => {
    for (const off of unsubscribe) off();
    stopLives();
    for (const channel of [...channels.values()]) closeChannel(channel, CLOSE_RESTART);
  };
}
