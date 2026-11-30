import { useEffect, useState, useSyncExternalStore } from "react";
import type {
  AppSourceActionResult,
  AppSourceCommit,
  AppSourceDraftOffer,
  AppSourceState,
  AppSourceWaiting,
} from "@stella/contracts/desktop/app-source";
import { isStellaDraft, preparingProgress } from "@stella/contracts/desktop/app-source";

let snapshot: AppSourceState | null = null;
let started = false;
const listeners = new Set<() => void>();

const emit = (next: AppSourceState) => {
  snapshot = next;
  for (const listener of listeners) listener();
};

const start = () => {
  const api = window.electronAPI?.appSource;
  if (started || !api) return;
  started = true;
  api.onState(emit);
  void api
    .getState()
    .then((next) => {
      if (next) emit(next);
    })
    .catch(() => {});
};

const subscribe = (listener: () => void) => {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useAppSourceState = () =>
  useSyncExternalStore(subscribe, () => snapshot);

export const useAutoUpdate = () => {
  const actual = useAppSourceState()?.autoUpdate ?? true;
  const [asked, setAsked] = useState<boolean | null>(null);
  useEffect(() => setAsked(null), [actual]);
  const set = (on: boolean) => {
    const api = window.electronAPI?.appSource;
    if (!api) return;
    setAsked(on);
    void api
      .setAutoUpdate(on)
      .then((result) => {
        if (!result.ok) setAsked(null);
      })
      .catch(() => setAsked(null));
  };
  return { on: asked ?? actual, set };
};

export const appSourceApi = () => window.electronAPI?.appSource ?? null;

let pending: string | null = null;
const pendingListeners = new Set<() => void>();
const setPending = (next: string | null) => {
  pending = next;
  for (const listener of pendingListeners) listener();
};
const subscribePending = (listener: () => void) => {
  pendingListeners.add(listener);
  return () => {
    pendingListeners.delete(listener);
  };
};

export const usePendingAppSourceAction = () =>
  useSyncExternalStore(subscribePending, () => pending);

export const runAppSourceAction = async (
  key: string,
  action: () => Promise<AppSourceActionResult>,
): Promise<AppSourceActionResult> => {
  setPending(key);
  try {
    return await action();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    setPending(null);
  }
};

type MergeOffer = Extract<AppSourceWaiting, { kind: "version" | "other-computer" }>;

export type AgentChange =
  | { kind: "draft"; offer: AppSourceDraftOffer }
  | { kind: "merge"; offer: MergeOffer }
  | { kind: "applied"; commit: AppSourceCommit };

const draftOffers = (state: AppSourceState) =>
  [...state.waiting, ...state.skipped].filter(
    (offer): offer is AppSourceDraftOffer =>
      offer.kind === "draft" && !isStellaDraft(offer.name),
  );

export const agentChange = (
  state: AppSourceState,
  agentId: string,
): AgentChange | null => {
  const offer = draftOffers(state).find((entry) => entry.agentId === agentId);
  if (offer) return { kind: "draft", offer };
  const merge = state.waiting.find(
    (entry): entry is MergeOffer =>
      (entry.kind === "version" || entry.kind === "other-computer") && entry.agentId === agentId,
  );
  if (merge) return { kind: "merge", offer: merge };
  const commit = state.recent.find((entry) => entry.agentId === agentId);
  return commit ? { kind: "applied", commit } : null;
};

/** A quick preparation finishes before it is worth a bar. */
const PREPARING_QUIET_MS = 1500;

/**
 * How far getting the new version ready is (0–1) and which step it is on, ticking while it runs;
 * null when nothing is being got ready.
 */
export const usePreparing = (state: AppSourceState | null) => {
  const preparing = state?.preparing ?? null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!preparing) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [preparing]);
  if (!preparing || now - preparing.started < PREPARING_QUIET_MS) return null;
  return { step: preparing.step, progress: preparingProgress(preparing, now) };
};

/** `progress` as a whole percent in the user's language, short of 100% until it is done. */
export const formatPreparing = (progress: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(
    Math.min(99, Math.floor(progress * 100)) / 100,
  );

export const versionOffer = (state: AppSourceState) =>
  state.waiting.find(
    (offer): offer is Extract<AppSourceWaiting, { kind: "version" }> =>
      offer.kind === "version",
  ) ?? null;

const EMPTY_AGENTS: ReadonlySet<string> = new Set();
const relayedAgents = new Map<string, ReadonlySet<string>>();
const relayedListeners = new Set<() => void>();
const subscribeRelayed = (listener: () => void) => {
  relayedListeners.add(listener);
  return () => {
    relayedListeners.delete(listener);
  };
};

export const publishRelayedAgents = (conversationId: string, agentIds: string[]) => {
  const known = relayedAgents.get(conversationId) ?? EMPTY_AGENTS;
  if (known.size === agentIds.length && agentIds.every((id) => known.has(id))) return;
  relayedAgents.set(conversationId, new Set(agentIds));
  for (const listener of relayedListeners) listener();
};

export const useRelayedAgents = (conversationId: string | null) =>
  useSyncExternalStore(subscribeRelayed, () =>
    conversationId ? (relayedAgents.get(conversationId) ?? EMPTY_AGENTS) : EMPTY_AGENTS,
  );
