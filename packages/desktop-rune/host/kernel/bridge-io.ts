// Process-lifetime bridge I/O to the Rune engine (Kernel anchor).
// Owns the binary frame buffer, fd4/fd5 streams, request/reply correlation, blobs, and engine event
// dispatch so reloadable host/main generations can swap in place without breaking the engine pipe.

import { writeSync } from "node:fs";
import type { P2pNodeEvent } from "@stella/contracts/p2p";
import { drawnMenus, drawsMenus } from "../services/drawn-menus";

export const now = () => performance.timeOrigin + performance.now();

const OP = { CREATE: 1, PROPS: 2, APPEND: 4, INSERT: 5, REMOVE: 6, COMMIT: 9, CMD: 10, BLOB: 11, FREE_BLOB: 12, TEXT: 13, FREE_TEXT: 14 } as const;

const enc = new TextEncoder();
let buf = new Uint8Array(1 << 16);
let view = new DataView(buf.buffer);
let len = 4;

function ensure(n: number) {
  if (len + n <= buf.length) return;
  let size = buf.length * 2;
  while (size < len + n) size *= 2;
  const next = new Uint8Array(size);
  next.set(buf.subarray(0, len));
  buf = next;
  view = new DataView(buf.buffer);
}
const u8 = (v: number) => { ensure(1); buf[len++] = v; };
const u32 = (v: number) => { ensure(4); view.setUint32(len, v, true); len += 4; };
const f64 = (v: number) => { ensure(8); view.setFloat64(len, v, true); len += 8; };
function bytes(b: Uint8Array) { ensure(b.length); buf.set(b, len); len += b.length; }
/** Writes a u32 length-prefixed UTF-8 string directly into `buf` without allocating a Uint8Array. */
function utf8U32(s: string) {
  const maxBytes = s.length * 3;
  ensure(4 + maxBytes);
  const { written } = enc.encodeInto(s, buf.subarray(len + 4));
  view.setUint32(len, written, true);
  len += 4 + written;
}
function utf8U8(s: string) {
  ensure(1 + s.length * 3);
  const { written } = enc.encodeInto(s, buf.subarray(len + 1));
  buf[len] = written;
  len += 1 + written;
}

/** Bridge counters (`/stats`): frames and ops sent, engine frames sealed (`commits`: React commits and
 *  direct `set` flushes), React commits alone (`renders`), and events read from the engine (`events`). */
export const stats = { frames: 0, bytes: 0, ops: 0, commits: 0, renders: 0, events: 0 };

export const ops = {
  create(id: number, type: string) { u8(OP.CREATE); u32(id); utf8U8(type); stats.ops++; },
  props(id: number, json: string) { u8(OP.PROPS); u32(id); utf8U32(json); stats.ops++; },
  append(parent: number, child: number) { u8(OP.APPEND); u32(parent); u32(child); stats.ops++; },
  insert(parent: number, child: number, before: number) { u8(OP.INSERT); u32(parent); u32(child); u32(before); stats.ops++; },
  remove(parent: number, child: number) { u8(OP.REMOVE); u32(parent); u32(child); stats.ops++; },
  cmd(v: unknown) { u8(OP.CMD); utf8U32(JSON.stringify(v)); stats.ops++; },
  blob(id: number, data: Uint8Array) { u8(OP.BLOB); u32(id); u32(data.length); bytes(data); stats.ops++; },
  freeBlob(id: number) { u8(OP.FREE_BLOB); u32(id); stats.ops++; },
  text(id: number, s: string) { u8(OP.TEXT); u32(id); utf8U32(s); stats.ops++; },
  freeText(id: number) { u8(OP.FREE_TEXT); u32(id); stats.ops++; },
};

/** What the next commit answers: which engine event (ack), when the work started (t0), and kind (1 = hot swap). */
export const commitCtx = { ack: 0, t0: 0, kind: 0 };
let generation = 0;
/** The generation of the last sealed commit. */
export const currentGeneration = () => generation;

let outFd = -1;
function fdOut(): number {
  if (outFd < 0) outFd = Number(process.env.STELLA_RUNE_BRIDGE_OUT_FD ?? 1);
  return outFd;
}

function writeAll(frame: Uint8Array) {
  const fd = fdOut();
  let off = 0;
  while (off < frame.length) off += writeSync(fd, frame, off, frame.length - off);
}

/** Length prefix plus a COMMIT op (u8 op, u32 generation, u32 ack, f64 t0, u8 kind). */
const EMPTY_COMMIT_FRAME = 4 + 18;
let held: Uint8Array[] | null = null;
let heldAt = 0;
let task: Uint8Array[] | null = null;
function write(frame: Uint8Array) {
  if (task) return void task.push(frame.slice());
  if (!held) return writeAll(frame);
  held.push(frame.slice());
  if (frame.length > EMPTY_COMMIT_FRAME) heldAt = now();
}

/** Frames as one: their ops back to back under one length prefix. */
function joinFrames(q: Uint8Array[]): Uint8Array {
  const body = q.reduce((n, f) => n + f.length - 4, 0);
  const all = new Uint8Array(body + 4);
  new DataView(all.buffer).setUint32(0, body, true);
  let at = 4;
  for (const f of q) { all.set(f.subarray(4), at); at += f.length - 4; }
  return all;
}

/**
 * Collects every frame written until this task's microtasks run and sends them as one frame, which
 * the engine applies in a single poll.
 */
export function joinTask() {
  if (task) return;
  task = [];
  queueMicrotask(() => {
    const q = task!;
    task = null;
    if (!q.length) return;
    const frame = q.length === 1 ? q[0]! : joinFrames(q);
    write(frame);
  });
}

/** Keeps every frame back (in order) until `releaseFrames`, so the engine goes on showing what it has. */
export function holdFrames() { held ??= []; heldAt = now(); }
/** When the last frame carrying ops was held. */
export const lastHeldAt = () => heldAt;
/** Sends the held frames' ops as one frame, which the engine applies in a single poll. */
export function releaseFrames() {
  const q = held;
  held = null;
  if (!q?.length) return;
  writeAll(joinFrames(q));
}

/** Whether ops are waiting for the next frame. */
export const opsPending = () => len > 4;

/** Seals the pending ops as one frame and writes it. */
export function flushFrame(commit = true) {
  if (commit) {
    stats.commits++;
    u8(OP.COMMIT); u32(++generation); u32(commitCtx.ack); f64(commitCtx.t0 || now()); u8(commitCtx.kind);
    commitCtx.ack = 0; commitCtx.t0 = 0; commitCtx.kind = 0;
  }
  if (len === 4) return;
  view.setUint32(0, len - 4, true);
  write(buf.subarray(0, len));
  stats.frames++; stats.bytes += len;
  len = 4;
  if (buf.length > (1 << 20)) {
    buf = new Uint8Array(1 << 16);
    view = new DataView(buf.buffer);
  }
}

/** Sends an imperative command right away, outside a commit. */
export function command(v: Record<string, unknown>) {
  ops.cmd(v);
  flushFrame(false);
}

export const ID_BASE = (globalThis as { __runeIdBase?: number }).__runeIdBase ?? 1;

let nextRid = ID_BASE;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

/** Sends a command and resolves with the engine's reply. */
export function request<T = void>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const rid = nextRid++;
  return new Promise<T>((resolve, reject) => {
    pending.set(rid, { resolve, reject });
    command({ ...args, cmd, rid });
  });
}

let nextBlob = ID_BASE;
/** Hands bytes (an image, a PNG, a response body) to the engine; refer to them as `blob:<id>`. */
export function blob(data: Uint8Array): number {
  const id = nextBlob++;
  ops.blob(id, data);
  flushFrame(false);
  return id;
}
export function freeBlob(id: number) { ops.freeBlob(id); flushFrame(false); }

// ---------------------------------------------------------------- events

export type Mods = { mod: boolean; shift: boolean; alt: boolean; ctrl: boolean; meta: boolean };
export type Rect = { x: number; y: number; width: number; height: number };
export type Display = { id: number; label?: string; primary: boolean; scaleFactor: number; bounds: Rect; workArea: Rect };

/** An element event, delivered to the element's `on*` prop by the reconciler. */
export type ElementEvent = { t: "ev"; n: number; e: string; seq: number; at: number; input?: number; [k: string]: unknown };

export type WindowEventKind =
  | "close-requested" | "closed" | "focus" | "blur" | "resize" | "maximize" | "unmaximize"
  | "enter-full-screen" | "leave-full-screen";

export type Appearance = { dark: boolean; accentColor?: string; reducedMotion?: boolean; reduceTransparency: boolean; increaseContrast: boolean; forcedColors: boolean };

export type MenuSheet = { title?: string; message?: string; destructive?: string; cancel?: string; alert?: boolean };

export type MenuItem = {
  id?: string; label?: string; type?: "normal" | "separator" | "checkbox" | "radio" | "submenu";
  enabled?: boolean; checked?: boolean; visible?: boolean; accelerator?: string; role?: string; submenu?: MenuItem[];
  selected?: boolean; icon?: string; destructive?: boolean;
};

export type EngineEvent =
  | ElementEvent
  | { t: "reply"; rid: number; ok: boolean; value?: unknown; error?: string }
  | { t: "window"; id: string | null; n: number; kind: WindowEventKind; w?: number; h?: number }
  | { t: "menu"; id: string }
  | { t: "webviewPressed"; window: string | null }
  | { t: "webviewMenu"; token: number; window: string | null; x: number; y: number; minWidth?: number; items: MenuItem[] }
  | { t: "tray"; id: string; kind: "click" | "menu"; item?: string }
  | { t: "shortcut"; accelerator: string; accel: string }
  | { t: "notification"; id: string | null; action: string; reply?: string | null }
  | ({ t: "appearance" } & Appearance)
  | { t: "power"; kind: "suspend" | "resume" | "lock-screen" | "unlock-screen"; user?: boolean }
  | { t: "open-url"; url: string }
  | { t: "reopen"; visible: boolean }
  | { t: "app.visible"; visible: boolean }
  | { t: "stage"; kind: "swipe"; side: "start" | "end" }
  | { t: "stage"; kind: "release"; open: boolean }
  | { t: "stage"; kind: "rest"; v: number }
  | { t: "rec"; result: unknown }
  | { t: "swapfx"; stage: "run" | "none" }
  | { t: "selection"; window: string | null; n: number; text: string; rect: SelectionRect }
  | { t: "selection"; window: string | null; n: number; cleared: true }
  | { t: "capture"; id: string; kind: "frame"; at: number; path: string }
  | ({ t: "inputhook"; type: InputHookType } & InputHookEvent)
  | { t: "audio"; id: string; kind: "ended" | "error"; message?: string }
  | { t: "mic"; gen: number; kind: "live" | "signal" | "audio" | "ended" | "failed"; ms?: number; pcm?: string; message?: string }
  | { t: "views"; id: string; gen: number; kind: "posts" | "warning" | "exit"; posts?: unknown[]; message?: string; exit?: "finished" | "failed" | "stopped" }
  | { t: "views"; id: ""; kind: "frame"; at: number; started?: number; presentsAt?: number; hz?: number }
  | ({ t: "p2p" } & P2pNodeEvent);

export type SelectionRect = { x: number; y: number; w: number; h: number };

export type InputHookType = "mousemove" | "mousedown" | "mouseup" | "wheel" | "keydown" | "keyup";
export type InputHookEvent = {
  x: number;
  y: number;
  time: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  button?: number;
  clicks?: number;
  keycode?: number;
  rawcode?: number;
  rotation?: number;
  direction?: number;
  amount?: number;
};

type EventOf<T extends EngineEvent["t"]> = Extract<EngineEvent, { t: T }>;
const listeners = new Map<string, Set<(e: any) => void>>();

/** Subscribes to engine events of one type; returns an unsubscribe function. */
export function onEngineEvent<T extends EngineEvent["t"]>(t: T, fn: (e: EventOf<T>) => void): () => void {
  let set = listeners.get(t);
  if (!set) listeners.set(t, (set = new Set()));
  set.add(fn);
  return () => { set!.delete(fn); };
}

/** Diagnostic snapshot of active engine-event listeners per event kind. */
export function bridgeListenerCounts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, set] of listeners) if (set.size > 0) out[k] = set.size;
  return out;
}

let elementDispatch: (e: ElementEvent) => void = () => {};
/** The reconciler routes element events to `on*` props. */
export function setElementDispatch(fn: (e: ElementEvent) => void) { elementDispatch = fn; }

export function dispatchEngineEvent(e: EngineEvent) {
  if (e.t === "reply") {
    const p = pending.get(e.rid);
    if (!p) return;
    pending.delete(e.rid);
    if (e.ok) p.resolve(e.value); else p.reject(new Error(e.error ?? "engine command failed"));
    return;
  }
  if (e.t === "ev") elementDispatch(e);
  const set = listeners.get(e.t);
  if (set) for (const fn of [...set]) { try { fn(e); } catch (err) { console.error("[bridge] listener failed", err); } }
}

/** `menu.popup` drawn in the window: the pick also comes as a `menu` event, as from the engine's native menu. */
export async function drawnPopup(items: MenuItem[], at: { window?: string; x?: number; y?: number; anchor?: string }): Promise<string | null> {
  const where = at.anchor ? { anchor: at.anchor } : { x: at.x ?? 0, y: at.y ?? 0 };
  const picked = await drawnMenus.open({ window: at.window ?? null, items, at: where });
  if (picked) dispatchEngineEvent({ t: "menu", id: picked });
  return picked;
}

// Kernel-lifetime drawn-menu handlers: installed once per process so hot-reloading host/bridge.ts never duplicates them.
onEngineEvent("window", (e) => {
  if (drawsMenus && e.kind === "blur") drawnMenus.dismiss(e.id);
});
onEngineEvent("webviewPressed", (e) => drawnMenus.dismiss(e.window));
onEngineEvent("webviewMenu", (e) => {
  void drawnMenus.open({ window: e.window, items: e.items, at: { x: e.x, y: e.y }, minWidth: e.minWidth, page: true }).then((id) => request("webview.menuPicked", { token: e.token, id }).catch(() => {}));
});

let listening = false;
/** Reads engine events until the engine closes the pipe, then exits. */
export async function listen(extra?: (e: EngineEvent) => void) {
  if (listening) return;
  listening = true;
  const inFd = Number(process.env.STELLA_RUNE_BRIDGE_IN_FD ?? 0);
  const stream = inFd === 0 ? Bun.stdin.stream() : Bun.file(inFd).stream();
  const dec = new TextDecoder();
  const parseChunk = (Bun as { JSONL?: { parseChunk?: (input: Uint8Array) => { values: EngineEvent[]; read: number; error: Error | null } } }).JSONL?.parseChunk;
  const emit = (e: EngineEvent) => {
    stats.events++;
    dispatchEngineEvent(e);
    extra?.(e);
  };
  if (typeof parseChunk === "function") {
    let pending: Uint8Array[] = [];
    let pendingLength = 0;
    for await (const chunk of stream) {
      const nl = chunk.lastIndexOf(10);
      if (nl < 0) {
        pending.push(chunk.slice());
        pendingLength += chunk.length;
        continue;
      }
      let data = chunk.subarray(0, nl + 1);
      if (pendingLength > 0) {
        const joined = new Uint8Array(pendingLength + data.length);
        let at = 0;
        for (const part of pending) {
          joined.set(part, at);
          at += part.length;
        }
        joined.set(data, at);
        data = joined;
      }
      pending = nl + 1 < chunk.length ? [chunk.slice(nl + 1)] : [];
      pendingLength = pending[0]?.length ?? 0;
      const res = parseChunk(data);
      for (let i = 0; i < res.values.length; i++) emit(res.values[i]!);
      if (!res.error) continue;
      for (const line of dec.decode(data.subarray(res.read)).split("\n")) {
        if (!line) continue;
        let e: EngineEvent;
        try { e = JSON.parse(line); } catch (err) { console.error("[bridge] bad event", line, err); continue; }
        emit(e);
      }
    }
    process.exit(0);
  }
  let rest = "";
  for await (const chunk of stream) {
    rest += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = rest.indexOf("\n")) >= 0) {
      const line = rest.slice(0, nl);
      rest = rest.slice(nl + 1);
      if (!line) continue;
      let e: EngineEvent;
      try { e = JSON.parse(line); } catch (err) { console.error("[bridge] bad event", line, err); continue; }
      emit(e);
    }
  }
  process.exit(0);
}
