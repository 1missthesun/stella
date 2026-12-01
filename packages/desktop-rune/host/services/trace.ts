// Host performance trace, on only under STELLA_RUNE_TRACE=1 (scripts/perf.ts sets it): React work per
// scheduler task, commit phases (ops and bytes sent), engine element events, and the commits that first
// mount elements whose id matches a watched pattern. Everything stays in memory until the control
// route `/trace` reads it. Off, nothing is wrapped and every hook is a constant `false` check.
//
// Rows are `[kind, name, start epoch ms, duration ms, a, b]`:
//   task   react.task | react.sync    React render + commit work in one scheduler task / microtask
//   commit commit                     commit phase; a = ops, b = bytes queued for the engine
//   event  <element event>            one engine element event, its handlers and sync re-render
//   mount  <pattern>                  a = the engine commit generation that first carries the element, b = its id
//   mark   <name>                     a UI mark (`globalThis.__stellaTrace.mark`)

export const TRACE = process.env.STELLA_RUNE_TRACE === "1";

type Row = [kind: string, name: string, at: number, dur: number, a?: number | string, b?: number | string];

const MAX_ROWS = 200_000;
let rows: Row[] = [];
const origin = performance.timeOrigin;
const epoch = (t: number) => origin + t;

const push = (row: Row) => {
  if (rows.length >= MAX_ROWS) rows = rows.slice(MAX_ROWS / 2);
  rows.push(row);
};

export const traceSpan = (kind: string, name: string, start: number, a?: number | string, b?: number | string) => {
  push([kind, name, epoch(start), performance.now() - start, a, b]);
};

export const traceMark = (name: string, a?: number | string, b?: number | string) => {
  push(["mark", name, epoch(performance.now()), 0, a, b]);
};

/** Ids watched for their first mount; `STELLA_RUNE_TRACE_WATCH` adds comma-separated regex sources. */
const DEFAULT_WATCH = ["^composer-input:", "^chat-row:", "^settings-", "^viewer", "^docked-viewer", "^display-", "^workspace-"];
let watch: { name: string; re: RegExp }[] = [];
const seen = new Set<string>();
export const setWatch = (sources: string[]) => {
  watch = sources.filter(Boolean).map((name) => ({ name, re: new RegExp(name) }));
};
const DEFAULT_WATCH_ALL = [...DEFAULT_WATCH, ...(process.env.STELLA_RUNE_TRACE_WATCH ?? "").split(",")];
setWatch(DEFAULT_WATCH_ALL);

let pendingMounts: { name: string; id: string }[] = [];
/** A created element's id: queued if it is the first match of a watched pattern since the last reset. */
export const traceCreated = (id: unknown) => {
  if (typeof id !== "string") return;
  for (const w of watch) {
    if (seen.has(w.name) || !w.re.test(id)) continue;
    seen.add(w.name);
    pendingMounts.push({ name: w.name, id });
  }
};
/** At a commit: the queued mounts land in the engine commit `generation`. */
export const traceCommitted = (generation: number) => {
  if (!pendingMounts.length) return;
  const at = epoch(performance.now());
  for (const m of pendingMounts) push(["mount", m.name, at, 0, generation, m.id]);
  pendingMounts = [];
};

/** Wraps a scheduler callback (and the continuations it returns) so each run is one `react.task` span. */
const timed = <F extends (...args: any[]) => any>(fn: F, name: string): F => {
  const run = ((...args: any[]) => {
    const start = performance.now();
    try {
      const next = fn(...args);
      return typeof next === "function" ? timed(next, name) : next;
    } finally {
      traceSpan("task", name, start);
    }
  }) as F;
  return run;
};

/** Before `Reconciler(config)`: times React's scheduler tasks and sync-lane microtasks. */
export function instrumentReact(config: { scheduleMicrotask: (fn: () => void) => void }) {
  if (!TRACE) return;
  // The CJS exports object (mutable, unlike an ESM namespace); the reconciler reads it when `Reconciler(config)` runs.
  const scheduler = require("scheduler") as { unstable_scheduleCallback: (p: number, cb: (...a: any[]) => any, o?: unknown) => unknown };
  const schedule = scheduler.unstable_scheduleCallback;
  if (!(schedule as { traced?: boolean }).traced) {
    const wrapped = (p: number, cb: (...a: any[]) => any, o?: unknown) => schedule(p, timed(cb, "react.task"), o);
    (wrapped as { traced?: boolean }).traced = true;
    scheduler.unstable_scheduleCallback = wrapped;
  }
  const micro = config.scheduleMicrotask;
  config.scheduleMicrotask = (fn) => micro(timed(fn, "react.sync"));
  // Here, before the reconciler is made: its profiling build times components only when it finds the hook then.
  (globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    inject: () => 1,
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => countRenders(root.current.child),
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
}

/** Host-element prop updates since the last reset, by element (`id`, else type): [commitUpdate calls, ones that changed what the engine draws]. */
let updates = new Map<string, [number, number]>();
export const traceUpdate = (label: string, changed: boolean) => {
  const u = updates.get(label);
  if (u) { u[0]++; if (changed) u[1]++; } else updates.set(label, [1, changed ? 1 : 0]);
};

/** Components React rendered since the last reset, by name (mounts included), read from each commit's fiber tree
 *  through the DevTools hook: a subtree React reused untouched is skipped, as React DevTools does. */
let renders = new Map<string, number>();
/** The renders whose props were unchanged: the component's own state, store or context changed. Each starts a cascade. */
let triggers = new Map<string, number>();
/** Each component's own render time (its children's left out), where the reconciler is the profiling build. */
let selfMs = new Map<string, number>();
type Fiber = { tag: number; type: any; flags: number; memoizedProps: unknown; alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null; actualDuration?: number };
const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]);
const fiberName = (f: Fiber): string => {
  const t = f.type;
  return t?.displayName ?? t?.name ?? t?.type?.displayName ?? t?.type?.name ?? t?.render?.name ?? "anonymous";
};
const countRenders = (fiber: Fiber | null) => {
  for (let f = fiber; f; f = f.sibling) {
    const fresh = f.alternate === null;
    if (COMPONENT_TAGS.has(f.tag) && (fresh || (f.flags & 1) === 1)) {
      const name = fiberName(f);
      renders.set(name, (renders.get(name) ?? 0) + 1);
      if (f.actualDuration !== undefined) {
        let own = f.actualDuration;
        for (let c = f.child; c; c = c.sibling) own -= c.actualDuration ?? 0;
        if (own > 0) selfMs.set(name, (selfMs.get(name) ?? 0) + own);
      }
      if (!fresh && f.memoizedProps === f.alternate!.memoizedProps) triggers.set(name, (triggers.get(name) ?? 0) + 1);
    }
    if (fresh || f.child !== f.alternate!.child) countRenders(f.child);
  }
};
export function traceRenders(reconciler: { injectIntoDevTools(...args: never[]): unknown }) {
  if (!TRACE) return;
  (reconciler.injectIntoDevTools as () => unknown)();
}

/** `/trace`: the rows since the last reset (`?reset=1` clears them and the watch's seen set and restores the default
 *  patterns; `?watch=a,b` replaces the patterns). */
export function traceRoute(q: URLSearchParams) {
  if (!TRACE) return { enabled: false };
  const top = [...updates].sort((a, b) => b[1][0] - a[1][0]).slice(0, Number(q.get("updates") ?? 40));
  const topRenders = [...renders].sort((a, b) => b[1] - a[1]).slice(0, Number(q.get("renders") ?? 40));
  const topTriggers = [...triggers].sort((a, b) => b[1] - a[1]).slice(0, 25);
  const topSelf = [...selfMs].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => [k, Math.round(v * 10) / 10]);
  const out = { enabled: true, rows, renders: Object.fromEntries(topRenders), triggers: Object.fromEntries(topTriggers), selfMs: Object.fromEntries(topSelf), renderCount: [...renders.values()].reduce((a, n) => a + n, 0), updates: Object.fromEntries(top), updateCalls: [...updates.values()].reduce((a, u) => a + u[0], 0), updateChanged: [...updates.values()].reduce((a, u) => a + u[1], 0) };
  if (q.get("watch") !== null) setWatch(q.get("watch")!.split(","));
  else if (q.get("reset") === "1") setWatch(DEFAULT_WATCH_ALL);
  if (q.get("reset") === "1") {
    rows = [];
    seen.clear();
    updates = new Map();
    renders = new Map();
    triggers = new Map();
    selfMs = new Map();
  }
  return out;
}

if (TRACE) (globalThis as { __stellaTrace?: unknown }).__stellaTrace = { mark: traceMark };
