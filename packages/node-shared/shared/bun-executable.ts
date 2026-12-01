import path from "node:path";

/** Executables of Stella's AOT build (kernel/shared/runtime-aot.ts), which the host and the runtime worker both run. */
const AOT_EXE_NAME = /^stella-[0-9a-f]{16}(?:\.exe)?$/;

/**
 * The AOT executable this process runs, or null. The host's copy points
 * `process.execPath` back at the launcher's Bun, so the scripts it starts
 * run on plain Bun, and keeps the executable here (the entry the build
 * writes, scripts/build-stella-aot.mjs); a worker's `process.execPath` is it.
 */
export const runningAotExecutable = (): string | null => {
  const exe = (globalThis as { __stellaAotExe?: string }).__stellaAotExe || process.execPath;
  return AOT_EXE_NAME.test(path.basename(exe).toLowerCase()) ? exe : null;
};

/** This process runs Stella's AOT-compiled executable, not Bun running a script. */
export const isStellaAotExecutable = (): boolean => runningAotExecutable() !== null;

/**
 * A Bun that runs scripts, for commands this process hands to other programs
 * (hooks, MCP bridges, shims). That is `process.execPath`, except in a
 * worker compiled ahead of time, whose executable only runs Stella: there it
 * is the launcher's Bun it was started beside (`STELLA_BUN_PATH`), the same
 * Bun the executable was built from.
 */
export const bunExecutable = (): string =>
  AOT_EXE_NAME.test(path.basename(process.execPath).toLowerCase())
    ? process.env.STELLA_BUN_PATH?.trim() || "bun"
    : process.execPath;
