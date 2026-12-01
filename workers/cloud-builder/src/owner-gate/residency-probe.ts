// TEMPORARY one-day diagnostic (remove after reading prod logs): names the
// OwnerGate invocation that stays open after its handler returned, and what it
// still has going (timers of any length, intervals, fetches and calls on any
// binding: Durable Objects, services, D1, R2, KV, waitUntil).
//
// Observation only. Every hook calls the real function with the same arguments
// and `this` and returns exactly its result; bookkeeping is bounded and never
// throws into a request. Each gate invocation runs inside an
// AsyncLocalStorage frame so work it schedules (including timer chains) is
// charged to it. Creation stacks are captured only for invocations of a method
// already seen open over 60 s after its handler returned.

import { AsyncLocalStorage } from "node:async_hooks";

type Sink = (event: string, fields: Record<string, unknown>) => void;

type Op = { label: string; at: number; stack?: string };

type Root = {
  probe: GateProbe;
  method: string;
  startedAt: number;
  returnedAt: number | null;
  open: Map<number, Op>;
  /** Ops started after the handler returned, by label. */
  after: Map<string, number>;
  afterCount: number;
  lastOpAt: number;
  stacks: string[];
  wantStacks: boolean;
};

const OPEN_AFTER_RETURN_MS = 60_000;
const REPORT_EVERY_MS = 10 * 60_000;
const REPORTS_PER_HOUR = 6;
const MAX_ROOTS = 512;
const MAX_OPEN_PER_ROOT = 256;
const MAX_LABELS = 32;
const ROOTS_PER_REPORT = 8;
const STACKS_PER_ROOT = 3;
const STACK_CHARS = 600;

const DURABLE_OBJECT_BINDINGS = new Set([
  "Sandbox",
  "BUILD_SESSIONS",
  "ORCHESTRATOR_SESSIONS",
  "OWNER_GATES",
  "MODEL_GATEWAY_OWNERS",
  "WORLDS",
  "APP_RELEASES",
  "SLACK_PREVIEW_DATA",
]);
const SERVICE_BINDINGS = new Set(["TELEMETRY", "BROWSER_GATEWAY", "MODEL_GATEWAY", "MODEL_GATEWAY_CONTROL", "APP_COMPILER"]);
const STORAGE_BINDINGS = new Set([
  "APP_BUILDS",
  "BACKUP_BUCKET",
  "AGENT_HOME",
  "CONVERSATION_ARCHIVE",
  "WORLDS_BUCKET",
  "DRIVE",
  "MEDIA",
  "CANVAS_SHARES",
  "APP_ROUTES",
  "ASN_POLICY",
]);
const D1_BINDINGS = new Set(["DB"]);

const als = new AsyncLocalStorage<Root>();
let nextOpId = 1;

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

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  value !== null &&
  (typeof value === "object" || typeof value === "function") &&
  typeof (value as { then?: unknown }).then === "function";

/** Notes an op for the current gate invocation; returns a token for `endOp`. */
const startOp = (label: string): [Root, number] | null => {
  try {
    const root = als.getStore();
    if (!root) return null;
    const now = Date.now();
    root.lastOpAt = now;
    if (root.returnedAt !== null) {
      root.afterCount += 1;
      if (root.after.size < MAX_LABELS || root.after.has(label)) {
        root.after.set(label, (root.after.get(label) ?? 0) + 1);
      }
    }
    root.probe.track(root);
    if (root.open.size >= MAX_OPEN_PER_ROOT) return null;
    const id = nextOpId++;
    const op: Op = { label, at: now };
    if (root.wantStacks && root.stacks.length < STACKS_PER_ROOT) {
      op.stack = shortStack();
      root.stacks.push(`${label}: ${op.stack}`);
    }
    root.open.set(id, op);
    return [root, id];
  } catch {
    return null;
  }
};

const endOp = (token: [Root, number] | null): void => {
  if (!token) return;
  try {
    const [root, id] = token;
    root.open.delete(id);
    root.probe.settle(root);
  } catch {}
};

const settleWith = (token: [Root, number] | null, value: unknown): void => {
  if (!token) return;
  if (!isThenable(value)) {
    endOp(token);
    return;
  }
  try {
    value.then(
      () => endOp(token),
      () => endOp(token),
    );
  } catch {
    endOp(token);
  }
};

const tracked = (label: string, call: () => unknown): unknown => {
  const token = startOp(label);
  let result: unknown;
  try {
    result = call();
  } catch (error) {
    endOp(token);
    throw error;
  }
  settleWith(token, result);
  return result;
};

// ── Isolate hooks: timers, intervals and fetch, charged to the current gate invocation (other classes have no frame). ──
let isolateInstalled = false;
const installIsolateHooks = (): void => {
  if (isolateInstalled) return;
  isolateInstalled = true;
  try {
    const g = globalThis as unknown as Record<string, unknown>;
    const realFetch = g.fetch as (...args: unknown[]) => unknown;
    g.fetch = function (this: unknown, ...args: unknown[]) {
      if (!als.getStore()) return Reflect.apply(realFetch, this, args);
      let host = "";
      try {
        const input = args[0];
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        host = new URL(url).host.slice(0, 80);
      } catch {}
      return tracked(`fetch:${host}`, () => Reflect.apply(realFetch, this, args));
    };
    const timers = new Map<unknown, [Root, number] | null>();
    const keyOf = (handle: unknown): unknown => {
      try {
        return handle !== null && typeof handle === "object" && Symbol.toPrimitive in handle ? Number(handle) : handle;
      } catch {
        return handle;
      }
    };
    const hookTimer = (setName: "setTimeout" | "setInterval", clearName: "clearTimeout" | "clearInterval") => {
      const realSet = g[setName] as (...args: unknown[]) => unknown;
      const realClear = g[clearName] as (...args: unknown[]) => unknown;
      const repeating = setName === "setInterval";
      g[setName] = function (this: unknown, callback: unknown, ms?: unknown, ...rest: unknown[]) {
        if (typeof callback !== "function" || !als.getStore()) {
          return Reflect.apply(realSet, this, [callback, ms, ...rest]);
        }
        const token = startOp(`${repeating ? "interval" : "timeout"}:${Number(ms ?? 0)}`);
        let key: unknown;
        const handle = Reflect.apply(realSet, this, [
          function (this: unknown, ...callbackArgs: unknown[]) {
            if (!repeating) {
              timers.delete(key);
              endOp(token);
            }
            return Reflect.apply(callback as (...a: unknown[]) => unknown, this, callbackArgs);
          },
          ms,
          ...rest,
        ]);
        try {
          key = keyOf(handle);
          if (token) timers.set(key, token);
        } catch {}
        return handle;
      };
      g[clearName] = function (this: unknown, handle: unknown) {
        try {
          const key = keyOf(handle);
          if (timers.has(key)) {
            const token = timers.get(key) ?? null;
            timers.delete(key);
            endOp(token);
          }
        } catch {}
        return Reflect.apply(realClear, this, [handle]);
      };
    };
    hookTimer("setTimeout", "clearTimeout");
    hookTimer("setInterval", "clearInterval");
  } catch {}
};

// ── Bindings ──
const wrapCalls = <T extends object>(target: T, label: string, wrapResult?: (key: string, result: unknown) => unknown): T => {
  try {
    return new Proxy(target, {
      get(t, prop) {
        const value: unknown = Reflect.get(t, prop);
        if (typeof prop !== "string" || prop === "then" || typeof value !== "function") return value;
        const fn = value as (...args: unknown[]) => unknown;
        // An apply trap keeps every other property of the callable (an RPC stub's nested names) as it was.
        return new Proxy(fn, {
          apply(_target, _self, args: unknown[]) {
            if (!als.getStore()) {
              const plain = Reflect.apply(fn, t, args);
              return wrapResult ? wrapResult(prop, plain) : plain;
            }
            const result = tracked(`${label}.${prop}`, () => Reflect.apply(fn, t, args));
            return wrapResult ? wrapResult(prop, result) : result;
          },
        });
      },
    });
  } catch {
    return target;
  }
};

const wrapD1Statement = (statement: unknown, label: string): unknown =>
  statement && typeof statement === "object"
    ? wrapCalls(statement as object, label, (key, result) => (key === "bind" ? wrapD1Statement(result, label) : result))
    : statement;

const wrapBinding = (name: string, value: object): object => {
  if (DURABLE_OBJECT_BINDINGS.has(name)) {
    return new Proxy(value, {
      get(ns, key) {
        const fn: unknown = Reflect.get(ns, key);
        if (typeof fn !== "function") return fn;
        if (key === "getByName" || key === "get") {
          return (...args: unknown[]) => {
            const stub = Reflect.apply(fn as (...a: unknown[]) => unknown, ns, args);
            return stub && typeof stub === "object" ? wrapCalls(stub as object, name) : stub;
          };
        }
        return (...args: unknown[]) => Reflect.apply(fn as (...a: unknown[]) => unknown, ns, args);
      },
    });
  }
  if (SERVICE_BINDINGS.has(name) || STORAGE_BINDINGS.has(name)) return wrapCalls(value, name);
  if (D1_BINDINGS.has(name)) {
    return wrapCalls(value, name, (key, result) => (key === "prepare" ? wrapD1Statement(result, name) : result));
  }
  return value;
};

/** One per gate instance. */
export class GateProbe {
  private readonly bornAt = Date.now();
  private readonly roots = new Set<Root>();
  private readonly staleMethods = new Set<string>();
  private lastReportAt = 0;
  private hourAt = 0;
  private reportsThisHour = 0;
  private droppedRoots = 0;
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
  }

  track(root: Root): void {
    if (this.roots.has(root)) return;
    if (this.roots.size >= MAX_ROOTS) {
      this.droppedRoots += 1;
      return;
    }
    this.roots.add(root);
  }

  settle(root: Root): void {
    if (root.returnedAt !== null && root.open.size === 0) this.roots.delete(root);
  }

  env<E extends object>(env: E): E {
    const cache = new Map<PropertyKey, unknown>();
    try {
      return new Proxy(env, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop);
          if (typeof prop !== "string" || value === null || (typeof value !== "object" && typeof value !== "function")) {
            return value;
          }
          if (cache.has(prop)) return cache.get(prop);
          let out: unknown = value;
          try {
            out = wrapBinding(prop, value as object);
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
      (ctx as unknown as { waitUntil: (promise: Promise<unknown>) => void }).waitUntil = (promise) => {
        settleWith(startOp("waitUntil"), promise);
        real(promise);
      };
    } catch {}
  }

  /** Runs one incoming gate invocation (or a call made outside any) in its own frame. */
  run(method: string, self: unknown, fn: (...args: unknown[]) => unknown, args: unknown[]): unknown {
    if (als.getStore()) return Reflect.apply(fn, self, args);
    let root: Root | null = null;
    try {
      this.report();
      root = {
        probe: this,
        method,
        startedAt: Date.now(),
        returnedAt: null,
        open: new Map(),
        after: new Map(),
        afterCount: 0,
        lastOpAt: 0,
        stacks: [],
        wantStacks: this.staleMethods.has(method),
      };
    } catch {
      return Reflect.apply(fn, self, args);
    }
    const current = root;
    return als.run(current, () => {
      let result: unknown;
      try {
        result = Reflect.apply(fn, self, args);
      } catch (error) {
        this.returned(current);
        throw error;
      }
      if (!isThenable(result)) {
        this.returned(current);
        return result;
      }
      this.track(current);
      try {
        result.then(
          () => this.returned(current),
          () => this.returned(current),
        );
      } catch {
        this.returned(current);
      }
      return result;
    });
  }

  private returned(root: Root): void {
    try {
      root.returnedAt = Date.now();
      this.settle(root);
    } catch {}
  }

  /** At most one bounded line per 10 minutes, and only when an invocation stayed open. */
  report(): void {
    try {
      const now = Date.now();
      if (now - this.lastReportAt < REPORT_EVERY_MS) return;
      if (now - this.hourAt >= 3_600_000) {
        this.hourAt = now;
        this.reportsThisHour = 0;
      }
      if (this.reportsThisHour >= REPORTS_PER_HOUR) return;
      const stale: Root[] = [];
      for (const root of this.roots) {
        const open =
          root.returnedAt === null
            ? now - root.startedAt > OPEN_AFTER_RETURN_MS
            : now - root.returnedAt > OPEN_AFTER_RETURN_MS &&
              (root.open.size > 0 ||
                (now - root.lastOpAt < OPEN_AFTER_RETURN_MS && root.lastOpAt - root.returnedAt > OPEN_AFTER_RETURN_MS));
        if (open) stale.push(root);
        else if (root.returnedAt !== null && root.open.size === 0) this.roots.delete(root);
      }
      if (stale.length === 0) return;
      this.lastReportAt = now;
      this.reportsThisHour += 1;
      stale.sort((a, b) => a.startedAt - b.startedAt);
      const invocations = stale.slice(0, ROOTS_PER_REPORT).map((root) => {
        this.staleMethods.add(root.method);
        const openByLabel = new Map<string, { n: number; oldestMs: number }>();
        for (const op of root.open.values()) {
          const entry = openByLabel.get(op.label) ?? { n: 0, oldestMs: 0 };
          entry.n += 1;
          entry.oldestMs = Math.max(entry.oldestMs, now - op.at);
          openByLabel.set(op.label, entry);
        }
        return {
          method: root.method,
          startedAgoMs: now - root.startedAt,
          returnedAgoMs: root.returnedAt === null ? null : now - root.returnedAt,
          open: [...openByLabel].slice(0, 12).map(([label, v]) => ({ label, ...v })),
          afterReturn: root.afterCount,
          afterLabels: [...root.after].sort((a, b) => b[1] - a[1]).slice(0, 8),
          ...(root.stacks.length ? { stacks: root.stacks } : {}),
        };
      });
      let ownerId = "";
      try {
        ownerId = this.ownerId();
      } catch {}
      this.sink("owner_gate_residency_probe", {
        ownerId,
        residentMs: now - this.bornAt,
        stale: stale.length,
        live: this.roots.size,
        ...(this.droppedRoots ? { droppedRoots: this.droppedRoots } : {}),
        invocations,
      });
    } catch {}
  }
}

/**
 * Runs every method of the gate class (and the classes it extends, up to the
 * Durable Object base) through the probe of the instance it is called on, so
 * each incoming invocation gets its own frame. Calls made inside an invocation
 * pass straight through.
 */
export const installGateProbe = (gateClass: { prototype: object }, stopAt: object, probeOf: (self: unknown) => GateProbe | undefined): void => {
  try {
    const seen = new Set<string>();
    for (let proto: object | null = gateClass.prototype; proto && proto !== stopAt && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === "constructor" || seen.has(name)) continue;
        seen.add(name);
        const descriptor = Object.getOwnPropertyDescriptor(proto, name);
        if (!descriptor || typeof descriptor.value !== "function") continue;
        const original = descriptor.value as (...args: unknown[]) => unknown;
        Object.defineProperty(gateClass.prototype, name, {
          ...descriptor,
          value: function (this: unknown, ...args: unknown[]) {
            if (als.getStore()) return Reflect.apply(original, this, args);
            let probe: GateProbe | undefined;
            try {
              probe = probeOf(this);
            } catch {}
            return probe ? probe.run(name, this, original, args) : Reflect.apply(original, this, args);
          },
        });
      }
    }
  } catch {}
};
