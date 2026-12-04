// A view's live data, the same on every platform: what `useData()` shows is the newer of the data
// its version carries (in the conversation's `view` call, or beside its file on a computer) and the
// data the account's view index holds for it (`viewIndex.data`). The index takes every version's
// data at the version's time, and `view({ slug, data })` with no source replaces it alone, from
// Stella, a task, a scheduled task or a watch, on any device or in the cloud. Each device watches
// the index for every open view (`<conversationId>/<slug>`, as its storage syncs) and swaps the
// running view's data the moment new data lands, with its code and saved state as they were.
import type { ViewLiveData } from "@stella/contracts/backend/view-index";

export type { ViewLiveData };

/** The owner's store, as this device reaches it (a BackendClient's `watch`). */
export type ViewDataBackend = {
  watch(view: "viewIndex.data", args: { id: string }, onValue: (state: ViewLiveData | null) => void, onError?: (error: unknown) => void): () => void;
};

/** Data and when it was written. */
export type TimedViewData = { data: unknown; at: number };

/**
 * The newest of a view's data candidates (later candidates win ties, so pass the index's last: on a
 * tie it holds the same data anyway). Null when none has data.
 */
export const newestViewData = (...candidates: ReadonlyArray<TimedViewData | null | undefined>): TimedViewData | null => {
  let best: TimedViewData | null = null;
  for (const candidate of candidates) if (candidate && (!best || candidate.at >= best.at)) best = candidate;
  return best;
};

const sameJsonValue = (a: unknown, b: unknown, depth: number): boolean => {
  if (a === b) return true;
  if (depth > 64) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    // Non-finite numbers (NaN, Infinity) serialize to `null` in JSON; fall back so edge cases match JSON.stringify.
    if (typeof a === "number" || typeof b === "number") return JSON.stringify(a) === JSON.stringify(b);
    return false;
  }
  const aArr = Array.isArray(a);
  if (aArr !== Array.isArray(b)) return false;
  if (aArr) {
    const aa = a as unknown[];
    const ba = b as unknown[];
    if (aa.length !== ba.length) return false;
    for (let i = 0; i < aa.length; i++) if (!sameJsonValue(aa[i], ba[i], depth + 1)) return false;
    return true;
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  if (typeof ao.toJSON === "function" || typeof bo.toJSON === "function") {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  let aCount = 0;
  for (const k in ao) {
    if (ao[k] === undefined) continue;
    aCount++;
    if (!(k in bo) || bo[k] === undefined || !sameJsonValue(ao[k], bo[k], depth + 1)) return false;
  }
  let bCount = 0;
  for (const k in bo) if (bo[k] !== undefined) bCount++;
  return aCount === bCount;
};

/** Whether two data values are the same JSON. */
export const sameViewData = (a: unknown, b: unknown): boolean => sameJsonValue(a, b, 0);

type Watch = {
  listeners: Set<(live: TimedViewData | null) => void>;
  value: TimedViewData | null;
  unwatch: (() => void) | null;
};

/**
 * Every open view's live data, from the signed-in account's view index: one watch per view however
 * many surfaces hold it, started again on the new account's backend after a switch (whose views
 * hear `null` first, so nothing one account wrote shows under another).
 */
export class ViewLiveDataSync {
  private client: ViewDataBackend | null = null;
  private readonly watches = new Map<string, Watch>();

  constructor(private readonly warn: (message: string, detail?: unknown) => void = () => undefined) {}

  /** The signed-in account's backend, or null while signed out. */
  connect(client: ViewDataBackend | null) {
    if (client === this.client) return;
    this.client = client;
    for (const [viewId, watch] of this.watches) {
      watch.unwatch?.();
      watch.unwatch = null;
      if (watch.value !== null) {
        watch.value = null;
        for (const listener of watch.listeners) listener(null);
      }
      this.start(viewId, watch);
    }
  }

  /** The newest live data heard for a view, or null. */
  current(viewId: string): TimedViewData | null {
    return this.watches.get(viewId)?.value ?? null;
  }

  /** Calls `listener` with each new live data for the view (and at once when some is known); returns the release. */
  watch(viewId: string, listener: (live: TimedViewData | null) => void): () => void {
    let watch = this.watches.get(viewId);
    if (!watch) {
      watch = { listeners: new Set(), value: null, unwatch: null };
      this.watches.set(viewId, watch);
      this.start(viewId, watch);
    }
    watch.listeners.add(listener);
    if (watch.value) listener(watch.value);
    const held = watch;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.listeners.delete(listener);
      if (held.listeners.size > 0 || this.watches.get(viewId) !== held) return;
      held.unwatch?.();
      this.watches.delete(viewId);
    };
  }

  private start(viewId: string, watch: Watch) {
    const client = this.client;
    if (!client) return;
    try {
      watch.unwatch = client.watch(
        "viewIndex.data",
        { id: viewId },
        (state) => {
          if (this.client !== client || this.watches.get(viewId) !== watch) return;
          const next = state && typeof state.dataAt === "number" ? { data: state.data, at: state.dataAt } : null;
          if (next === null ? watch.value === null : watch.value !== null && watch.value.at === next.at && sameViewData(watch.value.data, next.data)) return;
          watch.value = next;
          for (const listener of watch.listeners) listener(next);
        },
        // A server from before live data has no such view: views run on their versions' data, as before.
        (error) => this.warn(`live data for ${viewId} isn't available`, error),
      );
    } catch (error) {
      this.warn(`live data for ${viewId} isn't available`, error);
    }
  }
}
