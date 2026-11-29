import type { WorkerPeerLike } from "../peer-broker.js";
import { forkDelayed, type WorkerTimerHandle } from "../effect-runtime.js";
import * as HostBus from "./host-bus.js";
import * as ModelCatalog from "./model-catalog.js";
import * as RunnerModule from "./runner-module.js";
import * as WorkerSessions from "./sessions.js";
import { attachWorkerRpcHandlers, type WorkerRpcContext } from "./rpc.js";
import { lifecycleHandlers } from "./handlers/lifecycle.js";
import { chatHandlers } from "./handlers/chat.js";
import { runsHandlers } from "./handlers/runs.js";
import { localChatHandlers } from "./handlers/local-chat.js";
import { voiceHandlers } from "./handlers/voice.js";
import { mcpHandlers } from "./handlers/mcp.js";
import { runnerOpsHandlers } from "./handlers/runner-ops.js";
import { piChatHandlers } from "./handlers/pi-chat.js";

const BOOT_TRIM_DELAY_MS = 5_000;
const IDLE_TRIM_DELAY_MS = 6_000;
const IDLE_TRIM_MIN_INTERVAL_MS = 30_000;

const reclaimBunMemory = (): void => {
  const bun = (globalThis as { Bun?: { gc?: (sync?: boolean) => void; shrink?: () => void } }).Bun;
  bun?.gc?.(true);
  bun?.shrink?.();
};

export const createRuntimeWorkerServer = (
  peer: WorkerPeerLike,
): {
  interruptWork: () => Promise<void>;
  resumeWork: () => void;
  holdsWorkerAlive: () => boolean;
  prefetchRunner: () => void;
  shutdown: () => Promise<void>;
} => {
  const hostBus = HostBus.make(peer);
  const runnerModule = RunnerModule.make();
  const modelCatalog = ModelCatalog.make(hostBus);
  const sessions = WorkerSessions.make({ hostBus, modelCatalog, runnerModule });
  const ctx: WorkerRpcContext = {
    hostBus,
    modelCatalog,
    runnerModule,
    sessions,
  };

  let shuttingDown = false;
  let idleTrimTimer: WorkerTimerHandle | null = null;
  let lastTrimAt = 0;

  const runIdleTrim = (): void => {
    idleTrimTimer = null;
    if (shuttingDown) return;
    // Never during a turn or a request: the full GC holds the worker's one thread. Tried again
    // once the work settles rather than dropped.
    if (sessions.holdsWorkerAlive() || sessions.hasWork()) {
      scheduleIdleTrim();
      return;
    }
    lastTrimAt = Date.now();
    try {
      sessions.current()?.storage?.db?.exec("PRAGMA shrink_memory;");
    } catch {
      // Best-effort SQLite page cache reclaim.
    }
    reclaimBunMemory();
  };

  /** At most one trim per IDLE_TRIM_MIN_INTERVAL_MS: one asked for sooner waits for the interval's end. */
  const scheduleIdleTrim = (delayMs = IDLE_TRIM_DELAY_MS, force = false): void => {
    if (shuttingDown) return;
    const wait =
      force || lastTrimAt === 0
        ? delayMs
        : Math.max(delayMs, lastTrimAt + IDLE_TRIM_MIN_INTERVAL_MS - Date.now());
    idleTrimTimer?.cancel();
    idleTrimTimer = forkDelayed(wait, runIdleTrim);
  };

  attachWorkerRpcHandlers(
    peer,
    ctx,
    {
      ...lifecycleHandlers,
      ...chatHandlers,
      ...runsHandlers,
      ...localChatHandlers,
      ...voiceHandlers,
      ...mcpHandlers,
      ...runnerOpsHandlers,
      ...piChatHandlers,
    },
    () => scheduleIdleTrim(),
  );

  const holdsWorkerAlive = (): boolean => sessions.holdsWorkerAlive();

  const interruptWork = (): Promise<void> => sessions.interruptWork();

  const resumeWork = (): void => sessions.resumeWork();

  const prefetchRunner = (): void => {
    forkDelayed(0, () => {
      runnerModule.prefetch();
    });
    scheduleIdleTrim(BOOT_TRIM_DELAY_MS, true);
  };

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    idleTrimTimer?.cancel();
    idleTrimTimer = null;
    modelCatalog.dispose();
    await sessions.shutdown();
  };

  return { interruptWork, resumeWork, holdsWorkerAlive, prefetchRunner, shutdown };
};
