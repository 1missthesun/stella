// Zero-restart Host+Main generation loader and transactional hot-swapper (Kernel anchor).
// Loads Gen 1 (from bytecode `.cache/host/host-runtime.js` on bundled boot or from the isolated
// `host-swap-child.ts` builder on source boot) and swaps to Gen N+1 in place with:
//   - isolated child bundler (recycled on RSS/count/dep-change, stopped when idle)
//   - pre-teardown schema compatibility check
//   - AsyncLocalStorage InFlightGate draining
//   - transactional shortcut, tray, and protocol handovers
//   - post-swap health check with automatic rollback to last-good Gen N (and git checkout restore)
//   - FinalizationRegistry GC tracking + memory shrink + debounced `.cache/host` rebuild.

import { createRequire } from "node:module";
import path from "node:path";
import type { Subprocess } from "bun";
import type { HostSwapBuildReply, HostSwapBuildRequest } from "../services/host-swap-child";
import type { HostRuntimeStartOptions, HostRuntimeStarted } from "../services/host-runtime";
import { bridgeListenerCounts } from "./bridge-io";
import {
  HostGenerationScope,
  hostScopeDiagnostics,
  liveHostGenerations,
  runInHostScope,
  trackHostGeneration,
} from "./host-scope";
import {
  HOST_HANDOVER_SCHEMA,
  validateHandover,
  type ApplySettleSpec,
  type HostHandover,
  type HostSwapOutcome,
  type HostSwapStats,
} from "./handover";
import { createGenerationModuleResolver } from "./kernel-registry";
import {
  desktopApiVault,
  hostSwapHooks,
  inFlightGate,
  localOwnerServerVault,
  shortcutVault,
  trayVault,
  type SwapHostMainRequest,
} from "./platform-vault";
import { releaseSessionGeneration } from "../platform/session";
import { updateHostModule } from "../services/host-modules";
import { buildHostBundle } from "../services/host-bundle";

export type HostRuntimeExports = {
  HANDOVER_SCHEMA: number;
  canAdoptHandover(handover: HostHandover): boolean;
  getZodNamespace(): object;
  start(options: HostRuntimeStartOptions): Promise<HostRuntimeStarted>;
  teardown(options?: { keepRuntime?: boolean; settle?: ApplySettleSpec | null }): Promise<HostHandover>;
  healthCheck(): Promise<{ ok: boolean; reason?: string }>;
  finishHotSwappedApply(spec: ApplySettleSpec): Promise<void>;
  handleControl(req: Request): Promise<Response | null>;
};

type HostFactoryFn = (
  exports: Record<string, unknown>,
  require: NodeRequire,
  module: { exports: Record<string, unknown> },
  __filename: string,
  __dirname: string,
  setTimeout: typeof globalThis.setTimeout,
  setInterval: typeof globalThis.setInterval,
  clearTimeout: typeof globalThis.clearTimeout,
  clearInterval: typeof globalThis.clearInterval,
  process: NodeJS.Process,
) => void;

type LiveGeneration = {
  id: number;
  scope: HostGenerationScope;
  mod: HostRuntimeExports;
  started: HostRuntimeStarted;
};

type SavedGoodSource =
  | { kind: "code"; code: string }
  | { kind: "bootFile"; file: string };

type BuilderChild = {
  proc: Subprocess;
  ready: Promise<void>;
  builds: number;
  pending: Map<number, (reply: HostSwapBuildReply) => void>;
};

const STARTUP_TIMEOUT_MS = 60_000;
const IDLE_STOP_MS = 20_000;
const RECYCLE_AFTER_BUILDS = 15;
const RECYCLE_ABOVE_MB = 400;
const CACHE_REBUILD_DELAY_MS = 5_000;

function appRoot(): string {
  const fromGlobal = (globalThis as { __stellaAppPath?: string | ((rel: string) => string) }).__stellaAppPath;
  if (typeof fromGlobal === "function") return path.resolve(fromGlobal(""));
  if (typeof fromGlobal === "string" && fromGlobal) return path.resolve(fromGlobal);
  return path.resolve(import.meta.dir, "../../../..");
}

function hostRuntimeEntry(): string {
  return path.join(appRoot(), "packages", "desktop-rune", "host", "services", "host-runtime.ts");
}

function hostSwapChildScript(): string {
  return path.join(appRoot(), "packages", "desktop-rune", "host", "services", "host-swap-child.ts");
}

// ------------------------------------------------------------------ Isolated child builder

let nextReqId = 0;
let child: BuilderChild | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function retireBuilder(c: BuilderChild | null = child): void {
  if (!c) return;
  if (child === c) child = null;
  try { c.proc.kill(); } catch {}
}

function scheduleIdleStop(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (child && child.pending.size === 0) retireBuilder(child);
  }, IDLE_STOP_MS);
  idleTimer.unref?.();
}

function spawnBuilder(): BuilderChild {
  let resolveReady!: () => void;
  let rejectReady!: (err: Error) => void;
  let started = false;
  const c: BuilderChild = {
    proc: null!,
    ready: new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    }),
    builds: 0,
    pending: new Map(),
  };
  c.ready.catch(() => {});
  let startup: ReturnType<typeof setTimeout> | undefined;
  const script = hostSwapChildScript();
  c.proc = Bun.spawn([process.execPath, script], {
    cwd: path.dirname(script),
    env: process.env,
    stdio: ["ignore", "ignore", "inherit"],
    ipc(reply: HostSwapBuildReply) {
      if (reply.id === 0) {
        started = true;
        clearTimeout(startup);
        resolveReady();
        return;
      }
      const settle = c.pending.get(reply.id);
      if (settle) {
        c.pending.delete(reply.id);
        settle(reply);
      }
    },
    onExit(_proc, code, signal) {
      clearTimeout(startup);
      const why = `Host swap builder exited (${signal ?? code})`;
      if (!started) rejectReady(new Error(`${why} before it was ready`));
      for (const settle of c.pending.values()) {
        settle({ id: -1, ok: false, error: why, rssMb: 0 });
      }
      c.pending.clear();
      if (child === c) child = null;
    },
  });
  startup = setTimeout(() => {
    if (started) return;
    rejectReady(new Error(`Host swap builder didn't start within ${STARTUP_TIMEOUT_MS / 1000} s`));
    try { c.proc.kill(); } catch {}
  }, STARTUP_TIMEOUT_MS);
  startup.unref?.();
  return c;
}

export function freshHostBuilder(): void {
  if (child) retireBuilder(child);
}

async function buildHostRuntimeInChild(): Promise<Extract<HostSwapBuildReply, { ok: true }>> {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  const c = (child ??= spawnBuilder());
  await c.ready;
  const id = ++nextReqId;
  const entry = hostRuntimeEntry();
  const root = appRoot();
  const reply = await new Promise<HostSwapBuildReply>((resolve) => {
    c.pending.set(id, resolve);
    c.proc.send({ id, entry, repoRoot: root } satisfies HostSwapBuildRequest);
  });
  c.builds++;
  if (c.builds >= RECYCLE_AFTER_BUILDS || reply.rssMb > RECYCLE_ABOVE_MB) retireBuilder(c);
  else scheduleIdleStop();
  if (!reply.ok) throw new Error(reply.error);
  return reply;
}

process.once("exit", () => {
  if (child) retireBuilder(child);
});

// ------------------------------------------------------------------ Generation factory evaluation

function makeGenRequire(entryFile: string, scope: HostGenerationScope): NodeRequire {
  const baseRequire = createRequire(entryFile);
  const kernelResolver = createGenerationModuleResolver(scope);
  const genRequire = ((id: string) => {
    const intercepted = kernelResolver(id);
    if (intercepted !== undefined) return intercepted;
    return baseRequire(id);
  }) as unknown as NodeRequire;
  genRequire.resolve = baseRequire.resolve;
  genRequire.cache = baseRequire.cache;
  genRequire.extensions = baseRequire.extensions;
  genRequire.main = baseRequire.main;
  return genRequire;
}

function invokeHostFactory(factory: HostFactoryFn, entryFile: string, scope: HostGenerationScope): HostRuntimeExports {
  const mod = { exports: {} as Record<string, unknown> };
  const genRequire = makeGenRequire(entryFile, scope);
  runInHostScope(scope, () => {
    factory.call(
      mod.exports,
      mod.exports,
      genRequire,
      mod,
      entryFile,
      path.dirname(entryFile),
      scope.setTimeout,
      scope.setInterval,
      scope.clearTimeout,
      scope.clearInterval,
      scope.scopedProcess,
    );
  });
  return mod.exports as unknown as HostRuntimeExports;
}

function evalHostFactoryCode(code: string, generation: number, scope: HostGenerationScope): HostRuntimeExports {
  const entryFile = hostRuntimeEntry();
  const factory = (0, eval)(`${code}\n//# sourceURL=${entryFile}?hostgen=${generation}`) as HostFactoryFn;
  return invokeHostFactory(factory, entryFile, scope);
}

function loadHostFactoryBootFile(file: string, scope: HostGenerationScope): HostRuntimeExports {
  const entryFile = hostRuntimeEntry();
  const baseRequire = createRequire(entryFile);
  let factory: HostFactoryFn;
  try {
    factory = baseRequire(file) as HostFactoryFn;
  } finally {
    // Bun keeps required module exports alive after deleting cache entry unless cleared first.
    const cached = baseRequire.cache[file];
    if (cached) cached.exports = {};
    delete baseRequire.cache[file];
  }
  return invokeHostFactory(factory, entryFile, scope);
}

// ------------------------------------------------------------------ Swapper state & lifecycle

let genCounter = 0;
let swapsCount = 0;
let rollbacksCount = 0;
let lastSwapMs: number | null = null;
let lastBuildMs: number | null = null;
let lastTeardownMs: number | null = null;
let lastStartMs: number | null = null;
let lastHealthMs: number | null = null;

let activeGen: LiveGeneration | null = null;
let lastGoodSource: SavedGoodSource | null = null;
let bootWithEngine = true;
let bootExit: (code: number) => void = (code) => process.exit(code);

let gcTimer: ReturnType<typeof setTimeout> | null = null;
let cacheRebuildTimer: ReturnType<typeof setTimeout> | null = null;
let swapChain: Promise<unknown> = Promise.resolve();

function schedulePostSwapHousekeeping(): void {
  if (gcTimer) clearTimeout(gcTimer);
  gcTimer = setTimeout(() => {
    gcTimer = null;
    Bun.gc(true);
    Bun.shrink();
  }, 1_200);
  gcTimer.unref?.();

  if (cacheRebuildTimer) clearTimeout(cacheRebuildTimer);
  cacheRebuildTimer = setTimeout(() => {
    cacheRebuildTimer = null;
    void buildHostBundle().catch((error) => {
      console.error("[host-swap] background host bundle rebuild failed:", error);
    });
  }, CACHE_REBUILD_DELAY_MS);
  cacheRebuildTimer.unref?.();
}

export function getHostSwapStats(): HostSwapStats {
  return {
    generation: activeGen?.id ?? 0,
    swaps: swapsCount,
    rollbacks: rollbacksCount,
    liveHostGenerations: liveHostGenerations(),
    lastSwapMs,
    lastBuildMs,
    lastTeardownMs,
    lastStartMs,
    lastHealthMs,
    inFlightCalls: inFlightGate.inFlightCount,
    swapping: inFlightGate.swapping,
    scopes: hostScopeDiagnostics(),
    bridgeListeners: bridgeListenerCounts(),
    shortcutCount: shortcutVault.count(),
    trayCount: trayVault.count(),
    localOwnerPort: localOwnerServerVault.port,
    localOwnerWatchers: localOwnerServerVault.watchers.size,
  };
}

// Module-level hook functions (never nested inside `bootInitialHostRuntime` so they never capture Gen 1's lexical scope!).
const swapHostMainHook = (req: SwapHostMainRequest): Promise<HostSwapOutcome> => swapHostMain(req);
const getHostSwapStatsHook = (): HostSwapStats => getHostSwapStats();
const handleControlHook = async (req: Request): Promise<Response | null> => {
  const gen = activeGen;
  if (!gen) return null;
  return await runInHostScope(gen.scope, () => gen.mod.handleControl(req));
};

export async function bootInitialHostRuntime(options: {
  withEngine: boolean;
  exit(code: number): void;
  bootFile?: string | null;
}): Promise<{ window: HostRuntimeStarted["window"] }> {
  bootWithEngine = options.withEngine;
  bootExit = options.exit;

  const genId = ++genCounter;
  const scope = new HostGenerationScope(genId);

  let mod: HostRuntimeExports | null = null;
  let savedSource: SavedGoodSource | null = null;

  if (options.bootFile) {
    try {
      mod = loadHostFactoryBootFile(options.bootFile, scope);
      savedSource = { kind: "bootFile", file: options.bootFile };
    } catch (error) {
      console.error("[host-swap] bytecode host-runtime failed, building from source:", error);
    }
  }

  if (!mod) {
    const built = await buildHostRuntimeInChild();
    lastBuildMs = built.buildMs;
    mod = evalHostFactoryCode(built.code, genId, scope);
    savedSource = { kind: "code", code: built.code };
  }

  trackHostGeneration(genId, mod);
  const started = await runInHostScope(scope, () =>
    mod!.start({ generation: genId, withEngine: options.withEngine, exit: options.exit, handover: null }),
  );
  activeGen = { id: genId, scope, mod, started };
  lastGoodSource = savedSource;

  hostSwapHooks.swapHostMain = swapHostMainHook;
  hostSwapHooks.getStats = getHostSwapStatsHook;
  hostSwapHooks.handleControl = handleControlHook;

  // Return ONLY the Kernel-owned BrowserWindow so `runHost()` never retains Gen 1's `started` object!
  return { window: started.window };
}

/** Reloads `lastGoodSource` after a failed Gen N+1 start or health check. */
async function recoverLastGood(
  handover: HostHandover,
): Promise<{ ok: true; gen: LiveGeneration } | { ok: false; reason: string }> {
  if (!lastGoodSource) return { ok: false, reason: "No previous good generation is cached." };
  const recId = ++genCounter;
  const recScope = new HostGenerationScope(recId);
  const cleanHandover: HostHandover = {
    ...handover,
    appSource: { ...handover.appSource, settle: null },
  };
  try {
    shortcutVault.beginSwap();
    trayVault.beginSwap();
    const recMod =
      lastGoodSource.kind === "code"
        ? evalHostFactoryCode(lastGoodSource.code, recId, recScope)
        : loadHostFactoryBootFile(lastGoodSource.file, recScope);
    trackHostGeneration(recId, recMod);
    const recStarted = await runInHostScope(recScope, () =>
      recMod.start({
        generation: recId,
        withEngine: bootWithEngine,
        exit: bootExit,
        handover: cleanHandover,
      }),
    );
    shortcutVault.commitSwap();
    trayVault.commitSwap();
    const health = await runInHostScope(recScope, () => recMod.healthCheck());
    if (!health.ok) {
      try { await runInHostScope(recScope, () => recMod.teardown({ keepRuntime: true })); } catch {}
      recScope.dispose();
      releaseSessionGeneration(recId);
      return { ok: false, reason: `Recovered generation failed health check: ${health.reason ?? "unknown"}` };
    }
    return { ok: true, gen: { id: recId, scope: recScope, mod: recMod, started: recStarted } };
  } catch (error) {
    recScope.dispose();
    releaseSessionGeneration(recId);
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function swapHostMain(req: SwapHostMainRequest): Promise<HostSwapOutcome> {
  const run = swapChain.then(() => runSwapHostMain(req));
  swapChain = run.catch(() => {});
  return run;
}

async function runSwapHostMain(req: SwapHostMainRequest): Promise<HostSwapOutcome> {
  const prev = activeGen;
  if (!prev) {
    return { ok: false, fallback: "restart", reason: "No active host generation to swap." };
  }
  const t0 = performance.now();

  // Phase 1: Build Gen N+1 in isolated child BEFORE disrupting Gen N.
  if (req.freshBuilder || req.hasDepChanges) {
    freshHostBuilder();
  }
  let built: Extract<HostSwapBuildReply, { ok: true }>;
  try {
    built = await buildHostRuntimeInChild();
  } catch (error) {
    return {
      ok: false,
      fallback: "failed",
      reason: `Host runtime build failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const buildMs = built.buildMs;
  lastBuildMs = buildMs;

  // Pre-check handover schema compatibility BEFORE tearing down live Gen N!
  const currentSchema = prev.mod.HANDOVER_SCHEMA ?? HOST_HANDOVER_SCHEMA;
  if (built.handoverSchema !== currentSchema) {
    return {
      ok: false,
      fallback: "restart",
      reason: `Handover schema changed (${currentSchema} -> ${built.handoverSchema}); real restart required.`,
    };
  }

  // Phase 2: Enter InFlightGate, drain external async calls, teardown Gen N cleanly.
  const drain = await inFlightGate.beginSwap(5_000);
  if (!drain.drained) {
    console.warn(`[host-swap] proceeding after drain timeout (${drain.remaining} calls still active: ${drain.labels.join(", ")})`);
  }

  const tTeardown = performance.now();
  shortcutVault.beginSwap();
  trayVault.beginSwap();

  let handover: HostHandover;
  try {
    handover = await runInHostScope(prev.scope, () =>
      prev.mod.teardown({ keepRuntime: true, settle: req.settle ?? null }),
    );
  } catch (error) {
    inFlightGate.endSwap();
    return {
      ok: false,
      fallback: "restart",
      reason: `Teardown of generation ${prev.id} failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  desktopApiVault.setProvider(null, null);
  const disposedCounts = prev.scope.dispose();
  releaseSessionGeneration(prev.id);
  const teardownMs = Math.round(performance.now() - tTeardown);
  lastTeardownMs = teardownMs;

  const validated = validateHandover(handover, built.handoverSchema);
  if (!validated.ok) {
    // Try to bring Gen N back up cleanly before requesting a restart.
    const rec = await recoverLastGood(handover);
    if (rec.ok) activeGen = rec.gen;
    inFlightGate.endSwap();
    return { ok: false, fallback: "restart", reason: validated.reason };
  }

  // Phase 3: Evaluate & start Gen N+1 inside a fresh HostGenerationScope.
  const tStart = performance.now();
  const nextId = ++genCounter;
  const nextScope = new HostGenerationScope(nextId);
  let nextMod: HostRuntimeExports | null = null;
  let nextStarted: HostRuntimeStarted | null = null;
  let failureReason: string | null = null;

  try {
    nextMod = evalHostFactoryCode(built.code, nextId, nextScope);
    trackHostGeneration(nextId, nextMod);
    if (!nextMod.canAdoptHandover(validated.handover)) {
      failureReason = `Generation ${nextId} refused handover (schema ${validated.handover.schema}).`;
    } else {
      nextStarted = await runInHostScope(nextScope, () =>
        nextMod!.start({
          generation: nextId,
          withEngine: bootWithEngine,
          exit: bootExit,
          handover: validated.handover,
        }),
      );
      shortcutVault.commitSwap();
      trayVault.commitSwap();
    }
  } catch (error) {
    failureReason = `Generation ${nextId} failed during start: ${error instanceof Error ? error.message : String(error)}`;
  }

  const startMs = Math.round(performance.now() - tStart);
  lastStartMs = startMs;

  // Phase 4: Post-swap health check.
  const tHealth = performance.now();
  if (!failureReason && nextMod) {
    const health = await runInHostScope(nextScope, () => nextMod!.healthCheck());
    if (!health.ok) {
      failureReason = `Post-swap health check failed: ${health.reason ?? "unknown"}`;
    }
  }
  const healthMs = Math.round(performance.now() - tHealth);
  lastHealthMs = healthMs;

  // Automatic rollback on start failure OR failed health check!
  if (failureReason || !nextMod || !nextStarted) {
    rollbacksCount++;
    console.error(`[host-swap] gen ${nextId} failed (${failureReason}); rolling back to gen ${prev.id}`);
    if (nextMod) {
      try { await runInHostScope(nextScope, () => nextMod!.teardown({ keepRuntime: true })); } catch {}
    }
    desktopApiVault.setProvider(null, null);
    nextScope.dispose();
    releaseSessionGeneration(nextId);

    if (req.rollbackCheckout) {
      try { await req.rollbackCheckout(); } catch (error) {
        console.error("[host-swap] checkout rollback hook failed:", error);
      }
    }

    const recovered = await recoverLastGood(validated.handover);
    if (recovered.ok) {
      activeGen = recovered.gen;
      inFlightGate.endSwap();
      schedulePostSwapHousekeeping();
      return { ok: false, fallback: "rolled-back", reason: failureReason ?? "Unknown swap error." };
    }
    inFlightGate.endSwap();
    return {
      ok: false,
      fallback: "restart",
      reason: `${failureReason ?? "Swap failed"} (rollback also failed: ${recovered.reason})`,
    };
  }

  // Phase 5: Activate Gen N+1, sync shared modules (zod), swap UI if needed, roll back atomically if UI rejects!
  activeGen = { id: nextId, scope: nextScope, mod: nextMod, started: nextStarted };

  let zodUpdated = false;
  if (req.hasDepChanges) {
    try {
      zodUpdated = updateHostModule("zod", nextMod.getZodNamespace());
    } catch (error) {
      console.error("[host-swap] failed to update shared zod module:", error);
    }
  }

  // Release the gate BEFORE running UI swap / post-apply settlement so IPC & localOwner flow live!
  inFlightGate.endSwap();

  let uiSwapped = false;
  if (req.hasUiChanges || req.hasDepChanges || zodUpdated) {
    if (req.hasDepChanges || zodUpdated) {
      hostSwapHooks.uiBridge?.freshBuilder();
    }
    if (hostSwapHooks.uiBridge) {
      const uiRes = await hostSwapHooks.uiBridge.apply(req.paths, {
        freshBuilder: Boolean(req.hasDepChanges || zodUpdated),
      });
      if (uiRes.mode === "failed") {
        rollbacksCount++;
        console.error(`[host-swap] gen ${nextId} UI swap failed (${uiRes.error}); rolling back atomically to gen ${prev.id}`);
        await inFlightGate.beginSwap(2_000);
        let uiRollbackHandover = validated.handover;
        try {
          uiRollbackHandover = await runInHostScope(nextScope, () => nextMod!.teardown({ keepRuntime: true }));
        } catch {}
        desktopApiVault.setProvider(null, null);
        nextScope.dispose();
        releaseSessionGeneration(nextId);

        if (req.rollbackCheckout) {
          try { await req.rollbackCheckout(); } catch (error) {
            console.error("[host-swap] checkout rollback hook failed after UI reject:", error);
          }
        }

        const recovered = await recoverLastGood(uiRollbackHandover);
        if (recovered.ok) {
          activeGen = recovered.gen;
          if (zodUpdated) {
            try { updateHostModule("zod", recovered.gen.mod.getZodNamespace()); } catch {}
          }
          inFlightGate.endSwap();
          hostSwapHooks.uiBridge.freshBuilder();
          await hostSwapHooks.uiBridge.apply(req.paths, { freshBuilder: true, reload: uiRes.reloaded }).catch(() => {});
          schedulePostSwapHousekeeping();
          return {
            ok: false,
            fallback: "rolled-back",
            reason: uiRes.error || "UI failed to render after host swap.",
          };
        }
        inFlightGate.endSwap();
        return {
          ok: false,
          fallback: "restart",
          reason: `${uiRes.error || "UI failed to render"} (rollback also failed: ${recovered.reason})`,
        };
      }
      uiSwapped = uiRes.mode === "swap" || uiRes.mode === "hot";
    }
  }

  lastGoodSource = { kind: "code", code: built.code };
  swapsCount++;

  if (req.settle) {
    try {
      await runInHostScope(nextScope, () => nextMod!.finishHotSwappedApply(req.settle!));
    } catch (error) {
      console.error("[host-swap] finishHotSwappedApply failed:", error);
    }
  }

  const swapMs = Math.round(performance.now() - t0);
  lastSwapMs = swapMs;
  schedulePostSwapHousekeeping();

  console.error(
    `[host-swap] gen ${prev.id} -> ${nextId} (${req.reason}) in ${swapMs} ms ` +
    `(build ${buildMs}, teardown ${teardownMs}, start ${startMs}, health ${healthMs}; ` +
    `cleaned timers=${disposedCounts.timeouts + disposedCounts.intervals}, listeners=${disposedCounts.emitterListeners + disposedCounts.processListeners}, watchers=${disposedCounts.fsWatchers})`,
  );

  return {
    ok: true,
    generation: nextId,
    swapMs,
    buildMs,
    teardownMs,
    startMs,
    healthMs,
    uiSwapped,
  };
}
