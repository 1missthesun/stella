import type { PiChatSend } from "@stella/contracts/pi-chat";

export type QueuedSend = {
  conversationId: string;
  requestId: string;
  text: string;
  send?: PiChatSend;
  createdAtMs: number;
  order?: number;
  sentAfterSequence?: number;
  failed?: string;
};

type Deliver = (entry: QueuedSend) => Promise<unknown>;

const PREFIX = "stella:desktop-send-outbox:v1:";
const MAX_ENTRY_CHARS = 1_000_000;
const MAX_QUEUED = 64;
const RETRY_MS = [1_000, 2_000, 4_000, 8_000];
// A send the runtime hasn't taken this long after it was first offered to it (unreachable, restarting
// or not answering) shows as not sent. The clock starts at the first attempt, never before: a send
// still waiting its turn hasn't failed.
const GIVE_UP_MS = 30_000;
const NOT_TAKEN = "Stella's runtime on this computer isn't responding.";

const RUNTIME_GONE =
  /Stella runtime not available|runtime client is not connected|Stella's runtime is (?:not available|restarting)|Stella runtime is restarting|The Stella runtime is not running|Runtime worker is not running|RPC peer is closed|read ECONNRESET|write EPIPE/i;

export const runtimeUnavailable = (error: unknown): boolean =>
  RUNTIME_GONE.test(error instanceof Error ? error.message : String(error));

const storage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

const parse = (raw: string | null): QueuedSend | null => {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<QueuedSend>;
    return typeof value.conversationId === "string" &&
      typeof value.requestId === "string" &&
      typeof value.text === "string" &&
      typeof value.createdAtMs === "number"
      ? (value as QueuedSend)
      : null;
  } catch {
    return null;
  }
};

let entries: readonly QueuedSend[] = [];
let loaded = false;
const listeners = new Set<() => void>();
const delivering = new Set<string>();
let deliver: Deliver | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let attempt = 0;
let active: string | null = null;
const removed = new Set<string>();
const deadlines = new Map<string, ReturnType<typeof setTimeout>>();

const emit = (next: readonly QueuedSend[]) => {
  entries = next;
  for (const listener of listeners) listener();
};

const load = () => {
  if (loaded) return;
  loaded = true;
  const store = storage();
  if (!store) return;
  const found: QueuedSend[] = [];
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index);
    if (!key?.startsWith(PREFIX)) continue;
    const entry = parse(store.getItem(key));
    if (entry && key === PREFIX + entry.requestId) found.push(entry);
  }
  entries = found.sort(inSendOrder);
};

const inSendOrder = (a: QueuedSend, b: QueuedSend): number =>
  (a.order ?? 0) - (b.order ?? 0) || a.createdAtMs - b.createdAtMs;

const nextOrder = (): number =>
  entries.reduce((latest, entry) => Math.max(latest, entry.order ?? 0), 0) + 1;

const write = (entry: QueuedSend): boolean => {
  const store = storage();
  if (!store) return false;
  const raw = JSON.stringify(entry);
  if (raw.length > MAX_ENTRY_CHARS) return false;
  try {
    store.setItem(PREFIX + entry.requestId, raw);
    return true;
  } catch {
    return false;
  }
};

const disarmDeadline = (requestId: string) => {
  clearTimeout(deadlines.get(requestId));
  deadlines.delete(requestId);
};

const armDeadline = (requestId: string) => {
  disarmDeadline(requestId);
  deadlines.set(
    requestId,
    setTimeout(() => {
      deadlines.delete(requestId);
      if (isWaiting(requestId)) markFailed(requestId, NOT_TAKEN);
    }, GIVE_UP_MS),
  );
};

/** A send is being offered to the runtime: its deadline starts now, unless an earlier attempt started it. */
const attempting = (requestId: string) => {
  if (!deadlines.has(requestId) && isWaiting(requestId)) armDeadline(requestId);
};

const isWaiting = (requestId: string) =>
  entries.some((entry) => entry.requestId === requestId && !entry.failed);

const markFailed = (requestId: string, reason: string) => {
  disarmDeadline(requestId);
  const entry = entries.find((queued) => queued.requestId === requestId);
  if (!entry) return;
  const failed = { ...entry, failed: reason.slice(0, 500) || "Not sent." };
  write(failed);
  emit(entries.map((queued) => (queued.requestId === requestId ? failed : queued)));
};

const erase = (requestId: string) => {
  disarmDeadline(requestId);
  try {
    storage()?.removeItem(PREFIX + requestId);
  } catch {}
  emit(entries.filter((entry) => entry.requestId !== requestId));
};

const waiting = (conversationId: string) =>
  entries.filter((entry) => entry.conversationId === conversationId && !entry.failed);

const scheduleRetry = () => {
  clearTimeout(retryTimer);
  const delay = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
  attempt += 1;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    if (active) flushAll();
  }, delay);
};

/** Every chat's waiting sends, each chat's in order: a send queued in a chat that isn't open goes too (after a restart, say). */
const flushAll = () => {
  const chats = new Set(entries.filter((entry) => !entry.failed).map((entry) => entry.conversationId));
  for (const conversationId of chats) void desktopSendOutbox.flush(conversationId);
};

export const desktopSendOutbox = {
  subscribe(listener: () => void): () => void {
    load();
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot(): readonly QueuedSend[] {
    load();
    return entries;
  },
  setDeliver(next: Deliver): void {
    deliver = next;
  },
  setActive(conversationId: string | null): void {
    load();
    active = conversationId;
    if (conversationId) flushAll();
  },
  /** The caller is offering this send to the runtime itself. */
  claim(requestId: string): void {
    delivering.add(requestId);
    attempting(requestId);
  },
  release(requestId: string): void {
    delivering.delete(requestId);
  },
  wasRemoved(requestId: string): boolean {
    return removed.has(requestId);
  },
  keep(send: Omit<QueuedSend, "order">): boolean {
    load();
    if (entries.some((queued) => queued.requestId === send.requestId)) return true;
    const entry = { ...send, order: nextOrder() };
    if (entries.length >= MAX_QUEUED || !write(entry)) return false;
    emit([...entries, entry]);
    return true;
  },
  taken(requestId: string): void {
    if (entries.some((entry) => entry.requestId === requestId)) erase(requestId);
  },
  behind(conversationId: string, requestId: string): boolean {
    load();
    const queue = waiting(conversationId);
    const index = queue.findIndex((entry) => entry.requestId === requestId);
    return index > 0 || (index === -1 && queue.length > 0);
  },
  shownNotSent(requestId: string): boolean {
    return entries.some((entry) => entry.requestId === requestId && entry.failed !== undefined);
  },
  isQueued(requestId: string): boolean {
    return entries.some((entry) => entry.requestId === requestId && !entry.failed);
  },
  remove(requestId: string): void {
    removed.add(requestId);
    erase(requestId);
  },
  retry(requestId: string): void {
    const entry = entries.find((queued) => queued.requestId === requestId);
    if (!entry) return;
    const { failed: _failed, ...rest } = entry;
    write(rest);
    // A fresh deadline once it is offered again.
    disarmDeadline(requestId);
    emit(entries.map((queued) => (queued.requestId === requestId ? rest : queued)));
    attempt = 0;
    void this.flush(entry.conversationId);
  },
  async flush(conversationId: string): Promise<void> {
    load();
    const send = deliver;
    if (!send) return;
    for (const entry of waiting(conversationId)) {
      if (!isWaiting(entry.requestId)) continue;
      if (delivering.has(entry.requestId)) return;
      delivering.add(entry.requestId);
      attempting(entry.requestId);
      try {
        await send(entry);
        attempt = 0;
        erase(entry.requestId);
      } catch (error) {
        if (runtimeUnavailable(error)) {
          scheduleRetry();
          return;
        }
        markFailed(entry.requestId, error instanceof Error ? error.message : String(error));
      } finally {
        delivering.delete(entry.requestId);
      }
    }
  },
  later(): void {
    scheduleRetry();
  },
};
