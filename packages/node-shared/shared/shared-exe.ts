// What the Rune host and the runtime share about Stella's one executable
// (packages/runtime/kernel/shared/runtime-aot.ts has the design): the host's part of a build, the
// file a host process runs, and the markers that keep that file in place. Node built-ins only.

import { readdirSync, readFileSync, readlinkSync, rmSync, statSync } from "node:fs";
import path from "node:path";

export type RuntimeAotHostPart = {
  /** The Bun version that built it: the engine starts the host from it only on that pinned Bun. */
  readonly bun: string;
  /** Its boot bundle files, app-relative, with their stamps. */
  readonly files: Readonly<Record<string, string>>;
};

/** The executable a host process runs (set by the executable's entry), and whether it holds the tree now. */
export type SharedExeGlobal = { readonly exePath: string; readonly stamp: string; readonly fresh: boolean };
export const SHARED_EXE_GLOBAL = "__stellaSharedExe";
export const hostSharedExe = (): SharedExeGlobal | null => {
  const value = (globalThis as Record<string, unknown>)[SHARED_EXE_GLOBAL] as SharedExeGlobal | undefined;
  return value && typeof value.exePath === "string" && typeof value.stamp === "string" ? value : null;
};

export const SHARED_EXE_DIR_PARTS = ["packages", "desktop", "dist", "runtime-aot"] as const;

/** The boot bundle folders whose current build the executable holds for the host. */
export const HOST_BOOT_CACHE_DIRS = [
  ["packages", "desktop-rune", ".cache", "host"],
  ["packages", "desktop-rune", ".cache", "ui"],
] as const;

const fileStamp = (file: string): string | null => {
  try {
    const stat = statSync(file);
    return stat.isFile() ? `${Math.round(stat.mtimeMs)}:${stat.size}` : null;
  } catch {
    return null;
  }
};

const toPosix = (file: string) => file.split(path.sep).join("/");

/**
 * The code files of the boot bundles the host would boot from now (each cache's `current.json`
 * names its build folder), app-relative, with their stamps; null while there are none.
 */
export const currentHostBootFiles = (stellaRoot: string): Record<string, string> | null => {
  const files: Record<string, string> = {};
  for (const parts of HOST_BOOT_CACHE_DIRS) {
    const cache = path.join(stellaRoot, ...parts);
    let folder: string;
    let names: string[];
    try {
      const manifest = JSON.parse(readFileSync(path.join(cache, "current.json"), "utf8")) as { file?: unknown };
      if (typeof manifest.file !== "string" || !manifest.file) return null;
      folder = path.dirname(path.resolve(cache, manifest.file));
      names = readdirSync(folder);
    } catch {
      return null;
    }
    for (const name of names) {
      if (!name.endsWith(".js") || name.startsWith(".")) continue;
      const file = path.join(folder, name);
      const stamp = fileStamp(file);
      if (stamp) files[toPosix(path.relative(stellaRoot, file))] = stamp;
    }
  }
  return Object.keys(files).length > 0 ? files : null;
};

/** The published build's record (`current.json`), as far as the host part goes. */
export const readSharedExeRecord = (stellaRoot: string): { file?: string; host?: RuntimeAotHostPart } | null => {
  try {
    return JSON.parse(readFileSync(path.join(stellaRoot, ...SHARED_EXE_DIR_PARTS, "current.json"), "utf8")) as { file?: string; host?: RuntimeAotHostPart };
  } catch {
    return null;
  }
};

/** Whether the build holds the host's boot bundles as they are now (or there are none to hold yet). */
export const hostPartCurrent = (stellaRoot: string, build: { host?: RuntimeAotHostPart } | null): boolean => {
  const want = currentHostBootFiles(stellaRoot);
  if (!want) return true;
  const have = build?.host?.files;
  if (!have) return false;
  const keys = Object.keys(want);
  return keys.length === Object.keys(have).length && keys.every((key) => have[key] === want[key]);
};

const HELD = /^\.held-(worker-[0-9a-f]{16}(?:\.exe)?)-(\d+)$/;

/** Whether process `pid` runs `file`: on Linux its image says so (a crashed host's pid may be reused), elsewhere it is alive. */
const pidRuns = (pid: number, file: string): boolean => {
  if (process.platform === "linux") {
    try {
      return path.basename(readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, "")) === file;
    } catch {
      return false; // gone, or another user's (EACCES): not this user's host
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Executables a live host process runs, or an engine is starting a host from: it holds its file with `.held-<file>-<pid>`
 * (desktop-rune host/services/shared-exe.ts), so neither a build nor a worker start deletes it
 * under it. Markers of ended processes go.
 */
export const heldRuntimeAotExecutables = (dir: string): Set<string> => {
  const held = new Set<string>();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return held;
  }
  for (const name of names) {
    // An engine is starting a host from it (engine/src/main.rs `shared_exe`): the host's own hold
    // comes once it runs. A marker a host never cleared turns into `failed-host-` at the next start.
    const trying = /^\.host-try-(worker-[0-9a-f]{16})$/.exec(name);
    if (trying) {
      held.add(trying[1]!).add(`${trying[1]}.exe`);
      continue;
    }
    const match = HELD.exec(name);
    if (!match) continue;
    if (pidRuns(Number(match[2]), match[1]!)) held.add(match[1]!);
    else rmSync(path.join(dir, name), { force: true });
  }
  return held;
};

/** The marker a host process running `exePath` holds it with. */
export const runtimeAotHoldMarker = (exePath: string, pid = process.pid): string =>
  path.join(path.dirname(exePath), `.held-${path.basename(exePath)}-${pid}`);