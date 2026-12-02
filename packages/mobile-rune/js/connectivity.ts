// Whether the phone can reach the network, as a browser's `navigator.onLine` and its window
// `online` / `offline` events. The shared UI already waits on them: a send made while offline stays
// queued until `online` (use-conversation's `untilOnline`), the chat socket reconnects at once on
// `online`, attachment uploads retry. JavaScriptCore and V8 have no such signal of their own, and a
// fixed `onLine: true` made an offline send fail at once ("Not sent") instead of waiting.
//
// It is read from the requests themselves, so it needs nothing from the native side: a request that
// fails before any response (no route, no DNS, the connection lost) makes the app check the same
// server once; if that check can't reach it either, the phone is offline. Any response at all, from
// any request, is online again. While offline the check repeats (2 s, growing to 10 s), and at once
// when the app comes back to the front or the system says the network is back (Push's `online`).

const PROBE_TIMEOUT_MS = 8_000;
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 10_000;

type NativeFetch = (url: string, init: { method: string; signal?: AbortSignal }) => Promise<unknown>;

let online = true;
let probeOrigin: string | null = null;
let probing = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryMs = RETRY_FIRST_MS;
let send: NativeFetch | null = null;

const g = globalThis as { dispatchEvent?: (e: Event) => boolean; Event?: typeof Event };

const announce = (next: boolean) => {
  if (online === next) return;
  online = next;
  console.info(`[connectivity] ${next ? "online" : "offline"}`);
  try {
    if (g.dispatchEvent && g.Event) g.dispatchEvent(new g.Event(next ? "online" : "offline"));
  } catch {}
};

const originOf = (url: string): string | null => {
  const m = /^(https?:\/\/[^/?#]+)/i.exec(url);
  return m ? m[1]! : null;
};

const clearRetry = () => {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
};

const scheduleRetry = () => {
  if (retryTimer || online) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void probe();
  }, retryMs);
  retryMs = Math.min(RETRY_MAX_MS, Math.round(retryMs * 1.6));
};

/** One request to the server that last failed: any HTTP response means the network is there. */
async function probe(): Promise<void> {
  if (probing || !probeOrigin || !send) return;
  probing = true;
  clearRetry();
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), PROBE_TIMEOUT_MS);
  let reached = false;
  try {
    await send(`${probeOrigin}/`, { method: "HEAD", ...(controller ? { signal: controller.signal } : {}) });
    reached = true;
  } catch {
    reached = false;
  } finally {
    clearTimeout(timer);
    probing = false;
  }
  if (reached) {
    noteResponse();
  } else {
    announce(false);
    scheduleRetry();
  }
}

/** The fetch polyfill's own request function, used for the checks (installed by polyfills.ts). */
export function setConnectivityFetch(fetchImpl: NativeFetch): void {
  send = fetchImpl;
}

/** Any response (whatever its status): the network is there. */
export function noteResponse(): void {
  clearRetry();
  retryMs = RETRY_FIRST_MS;
  announce(true);
}

/** A request failed before any response: check whether the network is there at all. */
export function noteNetworkFailure(url: string): void {
  const origin = originOf(url);
  if (!origin) return;
  probeOrigin = origin;
  if (online) void probe();
  else scheduleRetry();
}

/** Something suggests the network may be back (the app in front again, the system's network event): check now. */
export function recheckConnectivity(): void {
  if (online) return;
  retryMs = RETRY_FIRST_MS;
  void probe();
}

export const isOnline = (): boolean => online;
