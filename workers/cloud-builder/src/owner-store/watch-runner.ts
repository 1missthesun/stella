import { WATCH_STATE_MAX_BYTES } from "@stella/contracts/backend/schedules";
import { sha256Hex } from "../hash.js";

const RUN_TIMEOUT_MS = 30_000;
const CPU_MS = 10_000;
const SUBREQUESTS = 50;
const FOUND_MAX_CHARS = 4_000;
const ERROR_MAX_CHARS = 1_000;
/** Scripts beyond this many characters go into more than one shared worker. */
const BUNDLE_MAX_CHARS = 4_000_000;
const REVISION_CACHE_MAX = 4_096;
const COMPATIBILITY_DATE = "2026-07-22";

/**
 * Runs one check, its own request with its own CPU and subrequest limits, whichever worker it is in. A script's
 * failure comes back as `{ ok: false }`; only the worker itself breaking (the CPU limit, memory, a load failure)
 * fails the request.
 */
const runCheck = `const text = (value) => (typeof value === "string" ? value.trim() : "");
const answer = (body) => new Answer(stringify(body), { headers: { "content-type": "application/json" } });
const run = async (input, load) => {
  try {
    const check = (await load()).default;
    if (typeof check !== "function") throw new Error("The watch script must export a default function.");
    if (input.loadOnly) return answer({ ok: true, found: "", state: input.state ?? null });
    const out = (await check({ state: input.state ?? null, ...(input.event ? { event: input.event } : {}) })) ?? {};
    return answer({
      ok: true,
      found: text(out.found),
      state: "state" in out ? (out.state ?? null) : (input.state ?? null),
    });
  } catch (error) {
    const message = error && error.stack ? String(error.stack) : String(error);
    return answer({ ok: false, error: message });
  }
};
`;

/** One watch alone in its worker: a script being tried before it is saved, or one that broke a shared worker. */
const SOLO_HARNESS = `const Answer = Response;
const stringify = JSON.stringify;
${runCheck}
export default {
  async fetch(request) {
    return run(await request.json(), () => import("./check.js"));
  },
};
`;

/**
 * The globals scripts in a shared worker most often reach for can't be replaced, so one script can't break
 * the rest by assigning over them. Scripts load on their first check, after this has run.
 */
const LOCKED_GLOBALS = [
  "fetch", "Request", "Response", "Headers", "URL", "URLSearchParams", "FormData", "Blob", "JSON", "Math", "Date",
  "Promise", "Object", "Array", "String", "Number", "Boolean", "Symbol", "Error", "TypeError", "RangeError",
  "RegExp", "Map", "Set", "WeakMap", "WeakSet", "crypto", "console", "setTimeout", "clearTimeout", "setInterval",
  "clearInterval", "AbortController", "AbortSignal", "TextEncoder", "TextDecoder", "atob", "btoa",
  "structuredClone", "queueMicrotask", "ReadableStream", "WritableStream", "TransformStream",
];

const sharedHarness = (members: readonly string[]): string => `const Answer = Response;
const stringify = JSON.stringify;
for (const name of ${JSON.stringify(LOCKED_GLOBALS)}) {
  try {
    // Many globals live on the global scope's prototype: an own, fixed property in front of it locks them too.
    const own = Object.getOwnPropertyDescriptor(globalThis, name);
    if (own && !own.configurable) continue;
    const value = globalThis[name];
    if (value === undefined) continue;
    Object.defineProperty(globalThis, name, { value, writable: false, enumerable: false, configurable: false });
  } catch {}
}
try { Object.freeze(JSON); } catch {}
const loaders = {
${members.map((id, index) => `  ${JSON.stringify(id)}: () => import("./w/${index}.js"),`).join("\n")}
};
${runCheck}
export default {
  async fetch(request) {
    const input = await request.json();
    const load = Object.hasOwn(loaders, input.id) ? loaders[input.id] : null;
    if (!load) return answer({ ok: false, error: "This watch isn't in this worker." });
    return run(input, load);
  },
};
`;

/** The workers' own code and settings: a change to them names new workers, so none is loaded with an old copy. */
let harnessRevisionMemo: Promise<string> | null = null;
const harnessRevision = (): Promise<string> =>
  (harnessRevisionMemo ??= sha256Hex(
    [SOLO_HARNESS, sharedHarness(["watch"]), COMPATIBILITY_DATE, CPU_MS, SUBREQUESTS].join("\u0000"),
  ).then((hash) => hash.slice(0, 8)));

export type WatchRun =
  | { ok: true; found: string; stateJson: string | null; durationMs: number }
  | { ok: false; error: string; durationMs: number };

/** The account's saved watch scripts, which share one worker. */
export type WatchBundleSource = {
  /** Every watch that can share it, with its script's revision (`watchScriptRevision`). */
  members: () => Promise<Array<{ scheduleId: string; rev: string }>>;
  /** Saved scripts by watch, to load the worker from. */
  scripts: (scheduleIds: readonly string[]) => Map<string, string>;
  /** A watch's stored revision doesn't match its script (an older writer changed it): work it out again. */
  stale: (scheduleId: string) => void;
};

const clip = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

/** A script's revision, its hash and length: what the shared worker is told apart by. Stored beside each saved script. */
export const watchScriptRevision = async (script: string): Promise<string> =>
  `${(await sha256Hex(script)).slice(0, 32)}-${script.length}`;

const revisionSize = (rev: string): number => Number(rev.slice(rev.lastIndexOf("-") + 1)) || 0;

const revisions = new Map<string, { script: string; rev: string }>();
const revisionOf = async (key: string, script: string): Promise<string> => {
  const known = revisions.get(key);
  if (known && known.script === script) return known.rev;
  const rev = await watchScriptRevision(script);
  if (revisions.size >= REVISION_CACHE_MAX) revisions.clear();
  revisions.set(key, { script, rev });
  return rev;
};

/**
 * Watches whose script broke a worker on its own (it ran past its CPU or memory, or wouldn't load): they keep
 * running in their own worker so they can't take the shared one down again, until their script changes.
 */
const runsAlone = new Map<string, string>();

/** Which of `chunks` shared workers a watch is in. */
const chunkOf = (scheduleId: string, chunks: number): number => {
  if (chunks <= 1) return 0;
  let hash = 0x811c9dc5;
  for (let index = 0; index < scheduleId.length; index++) {
    hash = Math.imul(hash ^ scheduleId.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0) % chunks;
};

type Invoked =
  | { lost: false; body: { ok?: unknown; found?: unknown; state?: unknown; error?: unknown } }
  | { lost: false; timedOut: true }
  | { lost: true; error: string };

const invoke = async (worker: WorkerStub, body: Record<string, unknown>): Promise<Invoked> => {
  try {
    const response = await worker
      .getEntrypoint(undefined, { limits: { cpuMs: CPU_MS, subRequests: SUBREQUESTS } })
      .fetch("https://watch.stella.internal/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(RUN_TIMEOUT_MS),
      });
    const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") {
      return { lost: true, error: `The check answered ${response.status} without a result.` };
    }
    return { lost: false, body: parsed };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return { lost: false, timedOut: true };
    return { lost: true, error: error instanceof Error ? error.message : String(error) };
  }
};

const sharedWorker = async (
  env: Cloudflare.Env,
  ownerId: string,
  scheduleId: string,
  rev: string,
  source: WatchBundleSource,
  /** The script is being tried before it is saved, so it differs from the saved one on purpose. */
  saving: boolean,
): Promise<WorkerStub | null> => {
  const members = (await source.members()).filter((member) => runsAlone.get(`${ownerId}:${member.scheduleId}`) !== member.rev);
  const self = members.find((member) => member.scheduleId === scheduleId);
  if (!self || self.rev !== rev) {
    // Its saved script has another revision than the one stored for it (an older writer saved it): store it again.
    if (self && !saving) source.stale(scheduleId);
    return null;
  }
  const total = members.reduce((sum, member) => sum + revisionSize(member.rev), 0);
  const chunks = Math.max(1, Math.ceil(total / BUNDLE_MAX_CHARS));
  const chunk = chunkOf(scheduleId, chunks);
  const mine = members
    .filter((member) => chunkOf(member.scheduleId, chunks) === chunk)
    .sort((a, b) => (a.scheduleId < b.scheduleId ? -1 : a.scheduleId > b.scheduleId ? 1 : 0));
  const key = (await sha256Hex(mine.map((member) => `${member.scheduleId}:${member.rev}`).join("\n"))).slice(0, 24);
  return env.LOADER.get(`watches:${ownerId}:${await harnessRevision()}:${key}`, async () => {
    const scripts = source.scripts(mine.map((member) => member.scheduleId));
    const modules: Record<string, string> = { "bundle.js": sharedHarness(mine.map((member) => member.scheduleId)) };
    // The worker's id names these exact scripts: one changed since can't be loaded under it. Every such
    // revision is worked out again, so the next check names the worker right.
    let changed = false;
    for (const [index, member] of mine.entries()) {
      const script = scripts.get(member.scheduleId);
      if (script === undefined || (await watchScriptRevision(script)) !== member.rev) {
        if (script !== undefined) source.stale(member.scheduleId);
        changed = true;
        continue;
      }
      modules[`w/${index}.js`] = script;
    }
    if (changed) throw new Error("A watch script changed while its worker was loading.");
    return {
      compatibilityDate: COMPATIBILITY_DATE,
      mainModule: "bundle.js",
      modules,
      limits: { cpuMs: CPU_MS, subRequests: SUBREQUESTS },
    };
  });
};

export const runWatchCheck = async (
  env: Cloudflare.Env,
  /** `event`: what set an event watch off; the script decides whether it is a finding. */
  input: {
    ownerId: string;
    scheduleId: string;
    script: string;
    stateJson: string | null;
    event?: unknown;
    /** Loads the script and checks its shape without calling it. */
    loadOnly?: boolean;
    /** The account's saved watches. Without it, or for a script not saved yet, the check runs alone. */
    bundle?: WatchBundleSource;
    /** A first check of a script about to be saved. */
    saving?: boolean;
  },
): Promise<WatchRun> => {
  const started = Date.now();
  const failed = (error: string): WatchRun => ({
    ok: false,
    error: clip(error, ERROR_MAX_CHARS),
    durationMs: Date.now() - started,
  });
  const finish = (invoked: Invoked): WatchRun => {
    if (invoked.lost) return failed(invoked.error);
    if ("timedOut" in invoked) return failed(`The check took longer than ${RUN_TIMEOUT_MS / 1000}s.`);
    const body = invoked.body;
    if (body.ok !== true) return failed(typeof body.error === "string" ? body.error : "The check failed.");
    const stateJson = body.state === null || body.state === undefined ? null : JSON.stringify(body.state);
    if (stateJson && stateJson.length > WATCH_STATE_MAX_BYTES) {
      return failed(`The check's state is larger than ${WATCH_STATE_MAX_BYTES} bytes; keep only what the next check compares against.`);
    }
    const found = typeof body.found === "string" ? clip(body.found.trim(), FOUND_MAX_CHARS) : "";
    return { ok: true, found, stateJson, durationMs: Date.now() - started };
  };
  try {
    let state: unknown = null;
    if (input.stateJson) {
      try {
        state = JSON.parse(input.stateJson);
      } catch {
        state = null;
      }
    }
    const body = {
      id: input.scheduleId,
      state,
      ...(input.event !== undefined ? { event: input.event } : {}),
      ...(input.loadOnly ? { loadOnly: true } : {}),
    };
    const aloneKey = `${input.ownerId}:${input.scheduleId}`;
    const rev = await revisionOf(aloneKey, input.script);
    const shared = input.bundle && !input.loadOnly && runsAlone.get(aloneKey) !== rev
      ? await sharedWorker(env, input.ownerId, input.scheduleId, rev, input.bundle, input.saving === true).catch((error: unknown) => {
          console.log(JSON.stringify({
            event: "watch_shared_worker_unavailable",
            scheduleId: input.scheduleId,
            error: clip(error instanceof Error ? error.message : String(error), 300),
          }));
          return null;
        })
      : null;
    if (shared) {
      const invoked = await invoke(shared, body);
      if (!invoked.lost) return finish(invoked);
      // The shared worker broke under this check: maybe this script did it, maybe one beside it. Run it alone.
      console.log(JSON.stringify({ event: "watch_shared_worker_lost", scheduleId: input.scheduleId, error: clip(invoked.error, 300) }));
    }
    const alone = env.LOADER.get(`watch-alone:${input.ownerId}:${input.scheduleId}:${await harnessRevision()}:${rev}`, () => ({
      compatibilityDate: COMPATIBILITY_DATE,
      mainModule: "harness.js",
      modules: { "harness.js": SOLO_HARNESS, "check.js": input.script },
      limits: { cpuMs: CPU_MS, subRequests: SUBREQUESTS },
    }));
    const invoked = await invoke(alone, body);
    if (invoked.lost && input.bundle) {
      // It broke its own worker too: it stays out of the shared one until its script changes.
      runsAlone.set(aloneKey, rev);
      console.log(JSON.stringify({ event: "watch_runs_alone", scheduleId: input.scheduleId, error: clip(invoked.error, 300) }));
    }
    return finish(invoked);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
};
