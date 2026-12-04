// Stops for turns in a paired computer's chats. A stop is saved on this device the moment it's
// asked for and goes to the computer whenever the computer can be reached, again after a dropped
// link or a restart, until the computer says it took it. Until then the chat shows "Stop requested";
// once it did, "Stopped". The computer takes the same stop any number of times.
import { useSyncExternalStore } from "react";
import type { P2pTurnStop } from "@stella/contracts/p2p";
import {
  onRemoteConversationsProvided,
  remoteConversations,
  subscribeRemoteConversations,
} from "@stella/contracts/remote-conversations";

type SavedStop = P2pTurnStop & { conversationId: string; requestedAtMs: number };

export type RemoteStopState = "requested" | "stopped" | null;

const STORAGE_KEY = "stella:p2p-stops:v1";
const MAX_STOPS = 64;
/** A computer away longer than this has long since ended whatever it was running for this device. */
const STOP_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** How long "Stopped" stays in the chat once the computer took the stop. */
const STOPPED_SHOWN_MS = 5_000;
const MAX_ID_CHARS = 512;

const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_ID_CHARS;

const storage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

const stopKey = (stop: SavedStop) => `${stop.conversationId}\0${stop.turnId ?? ""}\0${stop.clientMsgId ?? ""}`;

const parse = (raw: string | null): SavedStop[] => {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const oldest = Date.now() - STOP_TTL_MS;
  return parsed.flatMap((value): SavedStop[] => {
    if (!value || typeof value !== "object") return [];
    const entry = value as Record<string, unknown>;
    const turnId = isId(entry.turnId) ? entry.turnId : undefined;
    const clientMsgId = isId(entry.clientMsgId) ? entry.clientMsgId : undefined;
    if (!isId(entry.conversationId) || (!turnId && !clientMsgId)) return [];
    if (typeof entry.requestedAtMs !== "number" || entry.requestedAtMs < oldest) return [];
    return [
      {
        conversationId: entry.conversationId,
        ...(turnId ? { turnId } : {}),
        ...(clientMsgId ? { clientMsgId } : {}),
        requestedAtMs: entry.requestedAtMs,
      },
    ];
  });
};

let saved: SavedStop[] = parse(storage()?.getItem(STORAGE_KEY) ?? null);
/** Chats whose computer took a stop just now, until when "Stopped" shows. */
const stoppedUntil = new Map<string, number>();
const delivering = new Map<string, AbortController>();
const listeners = new Set<() => void>();
const states = new Map<string, RemoteStopState>();

const emit = () => {
  states.clear();
  for (const listener of listeners) listener();
};

const persist = (next: SavedStop[]): boolean => {
  const store = storage();
  if (!store) return false;
  try {
    if (next.length) store.setItem(STORAGE_KEY, JSON.stringify(next));
    else store.removeItem(STORAGE_KEY);
  } catch {
    return false;
  }
  saved = next;
  return true;
};

const settle = (stop: SavedStop, stopped: boolean, abort: AbortController) => {
  const key = stopKey(stop);
  if (delivering.get(key) === abort) delivering.delete(key);
  persist(saved.filter((entry) => stopKey(entry) !== key));
  if (stopped) {
    const until = Date.now() + STOPPED_SHOWN_MS;
    stoppedUntil.set(stop.conversationId, until);
    setTimeout(() => {
      if (stoppedUntil.get(stop.conversationId) !== until) return;
      stoppedUntil.delete(stop.conversationId);
      emit();
    }, STOPPED_SHOWN_MS);
  }
  emit();
};

const deliver = (stop: SavedStop) => {
  const key = stopKey(stop);
  const link = remoteConversations();
  if (delivering.has(key) || !link?.cancelTurn) return;
  const abort = new AbortController();
  delivering.set(key, abort);
  const target: P2pTurnStop = {
    ...(stop.turnId ? { turnId: stop.turnId } : {}),
    ...(stop.clientMsgId ? { clientMsgId: stop.clientMsgId } : {}),
  };
  // A link that throws at once fails like one that rejects: the stop stays saved and goes again.
  let sent: ReturnType<typeof link.cancelTurn>;
  try {
    sent = link.cancelTurn(stop.conversationId, target, abort.signal);
  } catch (error) {
    sent = Promise.reject(error);
  }
  sent.then(
    // A computer that unpaired this device runs nothing for it anymore: the stop goes with it.
    (result) => settle(stop, "stopped" in result, abort),
    () => {
      // Stopped from here (the link was replaced) or failed: it goes again on the next pump.
      if (delivering.get(key) === abort) delivering.delete(key);
    },
  );
};

const pump = () => {
  for (const stop of saved) deliver(stop);
};

let offComputers: (() => void) | null = null;
const watchComputers = () => {
  offComputers?.();
  for (const abort of delivering.values()) abort.abort();
  delivering.clear();
  offComputers = remoteConversations() ? subscribeRemoteConversations(pump) : null;
  pump();
};
onRemoteConversationsProvided(watchComputers);
watchComputers();

/**
 * Asks the computer holding this chat to stop a turn (by its id, or by the message that started
 * it). False only when the stop couldn't be saved on this device.
 */
export const requestRemoteStop = (conversationId: string, stop: P2pTurnStop): boolean => {
  if (!stop.turnId && !stop.clientMsgId) return false;
  const entry: SavedStop = { conversationId, ...stop, requestedAtMs: Date.now() };
  const key = stopKey(entry);
  if (!saved.some((known) => stopKey(known) === key)) {
    const next = [...saved, entry].slice(-MAX_STOPS);
    if (!persist(next)) return false;
  }
  stoppedUntil.delete(conversationId);
  emit();
  deliver(entry);
  return true;
};

const stateOf = (conversationId: string | null | undefined): RemoteStopState => {
  if (!conversationId) return null;
  const known = states.get(conversationId);
  if (known !== undefined) return known;
  const state: RemoteStopState = saved.some((stop) => stop.conversationId === conversationId)
    ? "requested"
    : (stoppedUntil.get(conversationId) ?? 0) > Date.now()
      ? "stopped"
      : null;
  states.set(conversationId, state);
  return state;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** "requested" while a stop for this chat waits for its computer, "stopped" just after it took one. */
export const useRemoteStop = (conversationId: string | null | undefined): RemoteStopState =>
  useSyncExternalStore(
    subscribe,
    () => stateOf(conversationId),
    () => null,
  );
