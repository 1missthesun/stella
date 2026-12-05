// What the Rune host and the runtime share about Stella's one executable
// (packages/runtime/kernel/shared/runtime-aot.ts has the design): the host's part of a build, the
// file a host process runs, and the markers that keep that file in place. Node built-ins only.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
/**
 * Boot bundle files left to load from disk with their bytecode (`STELLA_AOT_HOST_EXCLUDE`, comma-separated
 * names such as `host-runtime.js`): the builder leaves them out and the host's currency check agrees.
 */
const HOST_BOOT_EXCLUDED = new Set(
  (process.env.STELLA_AOT_HOST_EXCLUDE ?? "").split(",").map((name) => name.trim()).filter(Boolean),
);

export const currentHostBootFiles = (stellaRoot: string): Record<string, string> | null => {
  const files: Record<string, string> = {};
  for (const parts of HOST_BOOT_CACHE_DIRS) {
    const cache = path.join(stellaRoot, ...parts);
    let folder: string;
    let names: string[];
    try {
      const manifest = JSON.parse(readFileSync(path.join(cache, "current.json"), "utf8")) as { file?: unknown; stamps?: unknown };
      if (typeof manifest.file !== "string" || !manifest.file) return null;
      // Only a bundle of the tree as it is now: one built from other sources would send the host
      // on to Bun at every start until it is rebuilt.
      if (!sourcesMatch(stellaRoot, manifest.stamps)) return null;
      folder = path.dirname(path.resolve(cache, manifest.file));
      names = readdirSync(folder);
    } catch {
      return null;
    }
    for (const name of names) {
      if (!name.endsWith(".js") || name.startsWith(".") || HOST_BOOT_EXCLUDED.has(name)) continue;
      const file = path.join(folder, name);
      const stamp = fileStamp(file);
      if (stamp) files[toPosix(path.relative(stellaRoot, file))] = stamp;
    }
  }
  return Object.keys(files).length > 0 ? files : null;
};

// The boot bundle caches' own currency check (desktop-rune host/services/source-stamps.ts
// `currentBuild`): each recorded stamp, a file's mtime and size or a folder's sorted names, holds.
const UNSTAMPED_ENTRIES = new Set(["node_modules", ".git", ".cache", "out", "dist", "dist-electron"]);
const sourceStamp = (file: string): string | null => {
  try {
    const s = statSync(file);
    if (!s.isDirectory()) return `${s.mtimeMs}:${s.size}`;
    const names = readdirSync(file).filter((name) => !UNSTAMPED_ENTRIES.has(name)).sort();
    return `d:${createHash("sha256").update(names.join("\0")).digest("hex").slice(0, 32)}`;
  } catch {
    return null;
  }
};
const sourcesMatch = (stellaRoot: string, stamps: unknown): boolean => {
  if (!stamps || typeof stamps !== "object" || Array.isArray(stamps)) return false;
  const entries = Object.entries(stamps as Record<string, unknown>);
  return (
    entries.length > 0 &&
    entries.every(([key, want]) => typeof want === "string" && sourceStamp(path.isAbsolute(key) ? key : path.join(stellaRoot, key)) === want)
  );
};

/** The published build's record (`current.json`), as far as the host part goes. */
export const readSharedExeRecord = (stellaRoot: string): { file?: string; host?: RuntimeAotHostPart } | null => {
  try {
    return JSON.parse(readFileSync(path.join(stellaRoot, ...SHARED_EXE_DIR_PARTS, "current.json"), "utf8")) as { file?: string; host?: RuntimeAotHostPart };
  } catch {
    return null;
  }
};

/**
 * Whether the build holds the host's boot bundles as they are now (or there are none to hold yet,
 * or none are wanted: with STELLA_AOT_HOST=0 the engine ignores a host part, so one is no reason to build).
 */
export const hostPartCurrent = (stellaRoot: string, build: { host?: RuntimeAotHostPart } | null): boolean => {
  if (process.env.STELLA_AOT_HOST === "0") return true;
  const want = currentHostBootFiles(stellaRoot);
  if (!want) return true;
  const have = build?.host?.files;
  if (!have) return false;
  const keys = Object.keys(want);
  return keys.length === Object.keys(have).length && keys.every((key) => have[key] === want[key]);
};

const HELD = /^\.held-(worker-[0-9a-f]{16}(?:\.exe)?)-(\d+)$/;

/** Whether the engine that wrote a `.host-try-` marker (its pid) still runs; unreadable counts as running. */
const engineLives = (marker: string): boolean => {
  let pid: number;
  try {
    pid = Number(readFileSync(marker, "utf8").trim());
  } catch {
    return true;
  }
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

type Kernel32 = {
  OpenProcess: (access: number, inherit: number, pid: number) => unknown;
  QueryFullProcessImageNameW: (process: unknown, flags: number, name: unknown, size: unknown) => number;
  CloseHandle: (handle: unknown) => number;
};
let kernel32: { symbols: Kernel32; ptr: (value: ArrayBufferView) => unknown } | null | undefined;

/**
 * Windows: the image file name process `pid` runs, from the kernel (no `tasklist` child: a host
 * reads its markers on its boot path, where a child process costs 100-200 ms). `undefined` when
 * the process can't be opened (gone, or not this user's), null when the API isn't there (not Bun).
 */
const windowsImageName = (pid: number): string | null | undefined => {
  if (kernel32 === undefined) {
    try {
      // bun:ffi only here: this module otherwise loads with Node built-ins alone.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ffi = require("bun:ffi") as typeof import("bun:ffi");
      const lib = ffi.dlopen("kernel32.dll", {
        OpenProcess: { args: [ffi.FFIType.u32, ffi.FFIType.i32, ffi.FFIType.u32], returns: ffi.FFIType.ptr },
        QueryFullProcessImageNameW: { args: [ffi.FFIType.ptr, ffi.FFIType.u32, ffi.FFIType.ptr, ffi.FFIType.ptr], returns: ffi.FFIType.i32 },
        CloseHandle: { args: [ffi.FFIType.ptr], returns: ffi.FFIType.i32 },
      });
      kernel32 = { symbols: lib.symbols as unknown as Kernel32, ptr: ffi.ptr as (value: ArrayBufferView) => unknown };
    } catch {
      kernel32 = null;
    }
  }
  if (!kernel32) return null;
  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const handle = kernel32.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return undefined;
  try {
    const name = new Uint16Array(1024);
    const size = new Uint32Array([name.length]);
    if (!kernel32.symbols.QueryFullProcessImageNameW(handle, 0, kernel32.ptr(name), kernel32.ptr(size))) return null;
    return path.win32.basename(String.fromCharCode(...name.subarray(0, size[0])));
  } finally {
    kernel32.symbols.CloseHandle(handle);
  }
};

/**
 * Whether process `pid` runs `file`, by its image (a crashed host's pid may be reused): Linux reads
 * /proc, Windows asks the kernel, macOS asks `ps` (markers are few and read only by builds and
 * worker starts). When the image can't be read, a live pid counts.
 */
const pidRuns = (pid: number, file: string): boolean => {
  if (process.platform === "win32") {
    const image = windowsImageName(pid);
    if (typeof image === "string") return image.toLowerCase() === file.toLowerCase();
    // Not openable (gone, or denied) or not answerable: tasklist below decides. That costs a child
    // process, but only for a marker whose process isn't plainly running: once per crashed host.
  }
  if (process.platform === "linux") {
    try {
      return path.basename(readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, "")) === file;
    } catch {
      return false; // gone, or another user's (EACCES): not this user's host
    }
  }
  const image =
    process.platform === "darwin"
      ? spawnSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 })
      : process.platform === "win32"
        ? spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", timeout: 5000, windowsHide: true })
        : null;
  if (image && !image.error && image.status === 0) {
    const out = image.stdout.trim();
    if (process.platform === "darwin") return out !== "" && path.basename(out) === file;
    const name = /^"([^"]+)"/.exec(out)?.[1];
    return name !== undefined && name.toLowerCase() === file.toLowerCase();
  }
  if (image && !image.error && process.platform === "darwin") return false; // ps exits 1 for no such process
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
    // comes once it runs. The marker holds the file only while that engine (its pid, the marker's
    // text) lives: one a dead engine left turns into `failed-host-` at the next start from that
    // file, and goes with the file when a newer build replaced it first (build-worker-aot.mjs `prune`).
    const trying = /^\.host-try-(worker-[0-9a-f]{16})$/.exec(name);
    if (trying) {
      if (engineLives(path.join(dir, name))) held.add(trying[1]!).add(`${trying[1]}.exe`);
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