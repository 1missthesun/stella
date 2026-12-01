import type { CloudConversationOutboxAuthority } from "./conversation-outbox";

/**
 * A Stop on a cloud send that the server hasn't confirmed yet. It is kept apart from the send: the send
 * is done once its turn starts or its message shows up, but the Stop only once the server reports the
 * dispatch canceled or ended.
 */
export type PendingStop = {
  accountScope: string;
  ownerGeneration: string;
  clientMsgId: string;
  conversationId: string | null;
  dispatchId: string | null;
};

const STORAGE_KEY = "stella:cloud-pending-stops:v1";
const MAX_STOPS = 64;
const MAX_FIELD_CHARS = 512;

const field = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_FIELD_CHARS;

const parse = (value: unknown): PendingStop | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (!field(candidate.accountScope) || !field(candidate.ownerGeneration) || !field(candidate.clientMsgId)) {
    return null;
  }
  const conversationId = field(candidate.conversationId) ? candidate.conversationId : null;
  const dispatchId = field(candidate.dispatchId) ? candidate.dispatchId : null;
  if (!conversationId && !dispatchId) return null;
  return {
    accountScope: candidate.accountScope,
    ownerGeneration: candidate.ownerGeneration,
    clientMsgId: candidate.clientMsgId,
    conversationId,
    dispatchId,
  };
};

const storage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

const readAll = (): PendingStop[] => {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.flatMap((item) => parse(item) ?? []) : [];
  } catch {
    return [];
  }
};

const listeners = new Set<() => void>();

const writeAll = (stops: readonly PendingStop[]): void => {
  const store = storage();
  if (!store) return;
  if (stops.length) store.setItem(STORAGE_KEY, JSON.stringify(stops.slice(-MAX_STOPS)));
  else store.removeItem(STORAGE_KEY);
  for (const listener of listeners) listener();
};

const sameStop = (a: PendingStop, b: Pick<PendingStop, "accountScope" | "ownerGeneration" | "clientMsgId">) =>
  a.accountScope === b.accountScope && a.ownerGeneration === b.ownerGeneration && a.clientMsgId === b.clientMsgId;

export const pendingStops = {
  add(stop: PendingStop): void {
    try {
      writeAll([...readAll().filter((existing) => !sameStop(existing, stop)), stop]);
    } catch {}
  },
  remove(authority: CloudConversationOutboxAuthority, clientMsgId: string): void {
    try {
      const all = readAll();
      const next = all.filter((existing) => !sameStop(existing, { ...authority, clientMsgId }));
      if (next.length !== all.length) writeAll(next);
    } catch {}
  },
  list(authority: CloudConversationOutboxAuthority): PendingStop[] {
    return readAll().filter(
      (stop) => stop.accountScope === authority.accountScope && stop.ownerGeneration === authority.ownerGeneration,
    );
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
