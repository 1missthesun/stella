import path from "node:path";

import * as Effect from "effect/Effect";

import {
  pruneCompileCache,
  stellaNodeCompileCacheDir,
  tmpNodeCompileCacheDir,
} from "@stella/node-shared/shared/compile-cache.js";

/** First trim soon after the worker starts (off its startup path), then on this interval while it runs. */
const FIRST_PRUNE_DELAY_MS = 2 * 60_000;
const PRUNE_EVERY_MS = 6 * 60 * 60_000;

/**
 * The bytecode caches Stella's own processes fill: its disk compile cache, the old one under the temp folder (which
 * drains once nothing Stella starts writes there), and this worker's Bun transpiler cache, which every Bun its shells
 * start shares.
 */
const cacheDirs = (env: NodeJS.ProcessEnv): string[] => {
  const transpiler = env.BUN_RUNTIME_TRANSPILER_CACHE_PATH?.trim();
  const dirs = [
    stellaNodeCompileCacheDir(env),
    tmpNodeCompileCacheDir(),
    ...(transpiler && path.isAbsolute(transpiler) ? [transpiler] : []),
  ];
  return dirs.filter((dir, index) => dirs.indexOf(dir) === index);
};

/** Keeps the compile caches trimmed for as long as the worker runs. Returns a stop function. */
export const startCompileCacheUpkeep = (
  log: (event: string, data?: Record<string, unknown>) => void,
  env: NodeJS.ProcessEnv = process.env,
): (() => void) => {
  let running = false;
  const prune = async () => {
    if (running) return;
    running = true;
    try {
      for (const dir of cacheDirs(env)) {
        const result = await pruneCompileCache(dir);
        if (result.removedFiles > 0) log("upkeep.compile_cache_pruned", { ...result });
      }
    } catch (error) {
      log("upkeep.compile_cache_prune_failed", { message: error instanceof Error ? error.message : String(error) });
    } finally {
      running = false;
    }
  };
  // First trim after FIRST_PRUNE_DELAY_MS, then every PRUNE_EVERY_MS. Effect alone (no Fiber or Schedule module),
  // which the worker's boot already loads; the stop function interrupts the fiber.
  const fiber = Effect.runFork(
    Effect.promise(prune).pipe(
      Effect.delay(FIRST_PRUNE_DELAY_MS),
      Effect.andThen(Effect.forever(Effect.promise(prune).pipe(Effect.delay(PRUNE_EVERY_MS)))),
    ),
  );
  return () => fiber.interruptUnsafe();
};
