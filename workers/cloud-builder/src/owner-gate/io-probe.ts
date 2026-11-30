// TEMPORARY one-day diagnostic (remove after reading prod logs): finds the
// pending I/O that keeps an OwnerGate resident under
// `durable_object_io_tasks_prevent_eviction`. Observation only: every hook
// returns exactly what the real call returned, and bookkeeping never throws.

type Entry = { kind: string; label: string; at: number; stack: string };
type Sink = (event: string, fields: Record<string, unknown>) => void;

const MAX_ENTRIES = 256;
const STACK_CHARS = 700;
const REPORT_MIN_AGE_MS = 60_000;
const REPORT_EVERY_MS = 10 * 60_000;
const RESIDENT_AFTER_MS = 20 * 60_000;
const TIMER_MIN_MS = 10_000;
/** A pinned gate may get no alarm, so slow calls also log when they finally settle. */
const SLOW_SETTLE_MS = 60_000;
const SLOW_LOGS_PER_HOUR = 20;

/** Durable Object namespace bindings in wrangler.jsonc (`durable_objects.bindings`). */
const DURABLE_OBJECT_BINDINGS = new Set([
  "ORCHESTRATOR_SESSIONS",
  "BUILD_SESSIONS",
  "OWNER_GATES",
  "WORLDS",
  "MODEL_GATEWAY_OWNERS",
  "APP_RELEASES",
  "SLACK_PREVIEW_DATA",
  "Sandbox",
]);

const shortStack = (): string => {
  try {
    return (new Error().stack ?? "")
      .split("\n")
      .slice(3, 12)
      .map((line) => line.trim().replace(/^at /, ""))
      .join(" | ")
      .slice(0, STACK_CHARS);
  } catch {
    return "";
  }
};

class PendingSet {
  private readonly entries = new Map<number, Entry>();
  private nextId = 1;
  private slowWindowAt = 0;
  private slowInWindow = 0;
  dropped = 0;
  sink: Sink | undefined;
  context: () => Record<string, unknown> = () => ({});

  constructor(private readonly scope: "gate" | "isolate") {}

  start(kind: string, label: string): number {
    try {
      if (this.entries.size >= MAX_ENTRIES) {
        this.dropped += 1;
        return 0;
      }
      const id = this.nextId++;
      this.entries.set(id, { kind, label, at: Date.now(), stack: shortStack() });
      return id;
    } catch {
      return 0;
    }
  }

  end(id: number, outcome = "settled"): void {
    if (!id) return;
    const entry = this.entries.get(id);
    this.entries.delete(id);
    try {
      if (!entry || !this.sink) return;
      const now = Date.now();
      const ageMs = now - entry.at;
      if (ageMs < SLOW_SETTLE_MS) return;
      if (now - this.slowWindowAt >= 3_600_000) {
        this.slowWindowAt = now;
        this.slowInWindow = 0;
      }
      if (this.slowInWindow >= SLOW_LOGS_PER_HOUR) return;
      this.slowInWindow += 1;
      this.sink("owner_gate_io_slow", {
        ...this.context(),
        scope: this.scope,
        kind: entry.kind,
        label: entry.label,
        outcome,
        ageMs,
        stack: entry.stack,
      });
    } catch {}
  }

  oldest(now: number, limit: number) {
    const out: Array<{ kind: string; label: string; ageMs: number; stack: string }> = [];
    for (const entry of this.entries.values()) {
      if (now - entry.at < REPORT_MIN_AGE_MS) continue;
      out.push({ kind: entry.kind, label: entry.label, ageMs: now - entry.at, stack: entry.stack });
    }
    return out.sort((a, b) => b.ageMs - a.ageMs).slice(0, limit);
  }
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  value !== null &&
  (typeof value === "object" || typeof value === "function") &&
  typeof (value as { then?: unknown }).then === "function";

/** Settles `id` when `value` settles, without changing what the caller gets. */
const settleWith = (set: PendingSet, id: number, value: unknown): void => {
  if (!id) return;
  if (!isThenable(value)) {
    set.end(id);
    return;
  }
  try {
    value.then(
      () => set.end(id, "resolved"),
      () => set.end(id, "rejected"),
    );
  } catch {
    set.end(id);
  }
};

// Isolate-wide: other Durable Object classes share the isolate, so these are
// reported separately from the gate's own calls.
const isolate = new PendingSet("isolate");
let isolateInstalled = false;

const installIsolateHooks = (): void => {
  if (isolateInstalled) return;
  isolateInstalled = true;
  try {
    const g = globalThis as unknown as Record<string, unknown>;
    const realFetch = g.fetch as (...args: unknown[]) => unknown;
    g.fetch = function (this: unknown, ...args: unknown[]) {
      const result = Reflect.apply(realFetch, this, args);
      try {
        const input = args[0];
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        let host = url;
        try {
          host = new URL(url).host;
        } catch {}
        settleWith(isolate, isolate.start("fetch", host.slice(0, 120)), result);
      } catch {}
      return result;
    };
    const realSetTimeout = g.setTimeout as (...args: unknown[]) => unknown;
    const realClearTimeout = g.clearTimeout as (...args: unknown[]) => unknown;
    const timers = new Map<unknown, number>();
    const keyOf = (handle: unknown): unknown => {
      try {
        return handle !== null && typeof handle === "object" && Symbol.toPrimitive in handle
          ? Number(handle)
          : handle;
      } catch {
        return handle;
      }
    };
    g.setTimeout = function (this: unknown, callback: unknown, ms?: unknown, ...rest: unknown[]) {
      const delay = Number(ms ?? 0);
      if (!(delay >= TIMER_MIN_MS) || typeof callback !== "function") {
        return Reflect.apply(realSetTimeout, this, [callback, ms, ...rest]);
      }
      const id = isolate.start("timer", String(delay));
      let key: unknown;
      const handle = Reflect.apply(realSetTimeout, this, [
        function (this: unknown, ...callbackArgs: unknown[]) {
          isolate.end(id, "fired");
          timers.delete(key);
          return Reflect.apply(callback as (...a: unknown[]) => unknown, this, callbackArgs);
        },
        ms,
        ...rest,
      ]);
      try {
        key = keyOf(handle);
        if (id) timers.set(key, id);
      } catch {}
      return handle;
    };
    g.clearTimeout = function (this: unknown, handle: unknown) {
      try {
        const key = keyOf(handle);
        const id = timers.get(key);
        if (id !== undefined) {
          timers.delete(key);
          isolate.end(id, "cleared");
        }
      } catch {}
      return Reflect.apply(realClearTimeout, this, [handle]);
    };
  } catch {}
};

const wrapStub = <S extends object>(stub: S, label: string, set: PendingSet): S =>
  new Proxy(stub, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop);
      if (typeof prop !== "string" || prop === "then" || typeof value !== "function") return value;
      const method = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        const result = Reflect.apply(method, target, args);
        settleWith(set, set.start("rpc", `${label}.${prop}`), result);
        return result;
      };
    },
  });

/** One per gate instance: the gate's outbound Durable Object / service calls and waitUntil work. */
export class OwnerGateIoProbe {
  private readonly own = new PendingSet("gate");
  private readonly bornAt = Date.now();
  private lastReportAt = 0;
  private readonly sink: Sink;

  constructor(
    private readonly ownerId: () => string,
    sink: Sink,
  ) {
    this.sink = (event, fields) => {
      try {
        sink(event, fields);
      } catch {}
    };
    installIsolateHooks();
    this.own.sink = this.sink;
    this.own.context = () => ({ ownerId: this.safeOwnerId(), residentMs: Date.now() - this.bornAt });
    // The isolate's timers and fetches report through the first gate built in it.
    if (!isolate.sink) isolate.sink = this.sink;
  }

  private safeOwnerId(): string {
    try {
      return this.ownerId();
    } catch {
      return "";
    }
  }

  /** Env whose Durable Object namespaces report their stubs' calls. */
  env<E extends object>(env: E): E {
    const own = this.own;
    const cache = new Map<PropertyKey, unknown>();
    try {
      return new Proxy(env, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop);
          if (typeof prop !== "string" || value === null || typeof value !== "object") return value;
          if (cache.has(prop)) return cache.get(prop);
          let out: unknown = value;
          try {
            // By name: an RPC service binding answers every property with a
            // callable, so duck-typing would mistake one for a namespace.
            if (DURABLE_OBJECT_BINDINGS.has(prop)) {
              const record = value as Record<string, unknown>;
              out = new Proxy(record, {
                get(ns, key) {
                  const fn: unknown = Reflect.get(ns, key);
                  if (typeof fn !== "function") return fn;
                  if (key === "getByName" || key === "get") {
                    return (...args: unknown[]) =>
                      wrapStub(Reflect.apply(fn as (...a: unknown[]) => object, ns, args), prop, own);
                  }
                  return (...args: unknown[]) => Reflect.apply(fn as (...a: unknown[]) => unknown, ns, args);
                },
              });
            }
          } catch {
            out = value;
          }
          cache.set(prop, out);
          return out;
        },
      });
    } catch {
      return env;
    }
  }

  watchWaitUntil(ctx: DurableObjectState): void {
    try {
      const real = ctx.waitUntil.bind(ctx);
      const own = this.own;
      (ctx as unknown as { waitUntil: (promise: Promise<unknown>) => void }).waitUntil = (promise) => {
        settleWith(own, own.start("waitUntil", ""), promise);
        real(promise);
      };
    } catch {}
  }

  /** At most one bounded log line per REPORT_EVERY_MS, only when something is old or the gate is resident. */
  report(): void {
    try {
      const now = Date.now();
      if (now - this.lastReportAt < REPORT_EVERY_MS) return;
      const own = this.own.oldest(now, 10);
      const residentMs = now - this.bornAt;
      if (own.length === 0 && residentMs < RESIDENT_AFTER_MS) return;
      this.lastReportAt = now;
      this.sink("owner_gate_io_probe", {
        ownerId: this.safeOwnerId(),
        residentMs,
        pending: own,
        isolatePending: isolate.oldest(now, 6),
        ...(this.own.dropped || isolate.dropped
          ? { dropped: this.own.dropped + isolate.dropped }
          : {}),
      });
    } catch {}
  }
}
