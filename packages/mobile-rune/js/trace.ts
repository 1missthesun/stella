// Dev measurements (STELLA_TRACE=1): milestones for the app's marks file (`__stellaTrace.mark`)
// and, while a perf recording runs (the app calls `__stellaTraceCtl`), every JS task's run time
// by entry point plus the bridge's render/op/byte counts, written to Documents/jstrace-<label>.json;
// the "launch" recording runs from boot to the chat on screen.
import { stats } from "../../desktop-rune/host/bridge";
import { traceRoute } from "../../desktop-rune/host/services/trace";

/** With STELLA_RUNE_TRACE=1 too: React's work in the recording, as time by kind of task (`react.sync` is the work
 *  done in microtasks, which the entry points' run times above leave out), the components rendered and the ones
 *  that started a render themselves. */
const react = (reset: boolean) => {
  const t = traceRoute(new URLSearchParams(reset ? "reset=1" : "")) as { enabled: boolean; rows?: [string, string, number, number][]; renders?: unknown; triggers?: unknown; selfMs?: unknown; renderCount?: number; updateCalls?: number; updateChanged?: number };
  if (!t.enabled) return undefined;
  const ms: Record<string, number> = {};
  const n: Record<string, number> = {};
  for (const [kind, name, , dur] of t.rows ?? []) {
    const k = kind === "task" || kind === "commit" ? name : kind;
    ms[k] = (ms[k] ?? 0) + dur;
    n[k] = (n[k] ?? 0) + 1;
  }
  return { ms, n, renderCount: t.renderCount, renders: t.renders, triggers: t.triggers, selfMs: t.selfMs, updateCalls: t.updateCalls, updateChanged: t.updateChanged };
};

const ENTRIES = ["__runeEvent", "__timerFire", "__fetchEvent", "__wsEvent"] as const;

export function installTrace() {
  const g = globalThis as any;
  let rec: { label: string; t0: number; tasks: [string, number, number][]; busy: Record<string, number>; count: Record<string, number>; stats: typeof stats } | null = null;
  for (const name of ENTRIES) {
    const fn = g[name];
    if (typeof fn !== "function") continue;
    const short = name.slice(2);
    g[name] = function (this: unknown, ...args: unknown[]) {
      if (!rec) return fn.apply(this, args);
      const t0 = __native.now();
      try {
        return fn.apply(this, args);
      } finally {
        const r = rec;
        if (r) {
          const dt = __native.now() - t0;
          r.busy[short] = (r.busy[short] ?? 0) + dt;
          r.count[short] = (r.count[short] ?? 0) + 1;
          if (dt >= 2) r.tasks.push([short, t0 - __native.env.processStartMs, dt]);
        }
      }
    };
  }
  g.__stellaTrace = {
    mark: (name: string) => {
      __native.post(JSON.stringify({ cmd: "trace.mark", name }));
      if (name === "chat.ready" && rec?.label === "launch") g.__stellaTraceCtl("launch", false);
    },
  };
  g.__stellaTraceCtl = (label: string, on: boolean) => {
    if (on) {
      react(true);
      rec = { label, t0: __native.now(), tasks: [], busy: {}, count: {}, stats: { ...stats } };
      return;
    }
    const r = rec;
    rec = null;
    if (!r || r.label !== label) return;
    const delta = Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, v - (r.stats as any)[k]]));
    const out = { label, durMs: __native.now() - r.t0, busy: r.busy, count: r.count, bridge: delta, react: react(true), tasks: r.tasks };
    __native.writeFile(`${__native.env.documents}/jstrace-${label}.json`, JSON.stringify(out));
  };
  g.__stellaTraceCtl("launch", true);
}
