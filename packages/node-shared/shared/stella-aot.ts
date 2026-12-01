import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isStellaAotExecutable } from "./bun-executable.js";

/**
 * Stella as one AOT-compiled executable, built in place, that both of its
 * Bun processes run: the Rune host (main services and UI) and the runtime
 * worker. They stay two processes; they map the same file, so the OS shares
 * its read-only pages (Bun itself and the compiled code) between them.
 *
 * Bun's AOT compiler (`bun build --compile --aot`) turns every module into
 * machine code ahead of time. Built `--compile-in-place` with every module
 * listed as an entry point, the executable keeps each module at its real path
 * in this checkout, and `--aot-allow-code-from-disk` lets it load other files
 * from disk (UI hot swaps, live tool edits, extensions) into the same module
 * registry, linked to the compiled instances. A module that was compiled in
 * always runs its compiled code, whatever its file now holds, so each role
 * uses an executable only while the sources it was built from are unchanged:
 *   - the worker while `runtimeStamp` matches the runtime's sources
 *     (`checkRuntimeAot`, packages/runtime/kernel/shared/runtime-aot.ts);
 *   - the host while every `host.stamps` entry matches (the host's own check,
 *     packages/desktop-rune/host/services/host-aot.ts).
 * The UI's boot bundle is compiled in under a path of its own (`host.ui`), so
 * a newer one simply loads from disk until the next build.
 *
 * Builds land as `stella-<id>[.exe]` with a record `stella-<id>.json` beside
 * it; `current.json` moves to the newest atomically, so a running process
 * keeps the file it was started from. A build whose worker or host could not
 * start is marked failed for that role and not used for it again.
 *
 * The compiler is the launcher's Bun (`bun` in packages/desktop/launcher.json),
 * an AOT-capable one: the executable is built from the very Bun everything
 * else runs on, and no second Bun is downloaded.
 */

export const RUNTIME_AOT_DIR_PARTS = ["packages", "desktop", "dist", "aot"] as const;

export const RUNTIME_AOT_FORMAT = 2;

/** Set in the environment of a worker started from an AOT build: the runtime stamp it was built from. */
export const RUNTIME_AOT_STAMP_ENV = "STELLA_RUNTIME_AOT_STAMP";
/** Which of the executable's programs a process runs: `worker` (the default) or `host`. */
export const STELLA_AOT_ROLE_ENV = "STELLA_AOT_ROLE";

export type StellaAotRole = "worker" | "host";

export const runtimeAotDir = (stellaRoot: string): string =>
  path.join(stellaRoot, ...RUNTIME_AOT_DIR_PARTS);

export const runtimeAotExeName = (id: string): string =>
  `stella-${id.slice(0, 16)}${process.platform === "win32" ? ".exe" : ""}`;

export const AOT_EXE_NAME = /^stella-[0-9a-f]{16}(?:\.exe)?$/;

export type StellaAotBuild = {
  readonly format: number;
  /** Fingerprint of everything compiled in. */
  readonly id: string;
  readonly file: string;
  readonly platform: string;
  readonly arch: string;
  /** Real path of the checkout it was built in: an in-place build only runs there. */
  readonly appRoot: string;
  readonly compilerVersion: string;
  readonly compilerPath: string;
  readonly modules: number;
  readonly builtAt: string;
  /** The runtime sources it holds (computeRuntimeSourceStamp). */
  readonly runtimeStamp: string;
  /** The host it holds, when it holds one. */
  readonly host: {
    /** Size and mtime stamps of the host's inputs (desktop-rune host/services/source-stamps.ts). */
    readonly stamps: Record<string, string>;
    /** The UI boot bundle compiled in: `cache` is the boot file it was made from, `file` its compiled form. */
    readonly ui: { readonly cache: string; readonly file: string } | null;
    /** The UI build mode its React is (`--compile` builds production code). */
    readonly mode: "production";
  } | null;
};

const isRecord = (value: unknown): value is StellaAotBuild => {
  const parsed = value as Partial<StellaAotBuild> | null;
  return (
    parsed?.format === RUNTIME_AOT_FORMAT &&
    typeof parsed.id === "string" &&
    typeof parsed.file === "string" &&
    AOT_EXE_NAME.test(parsed.file) &&
    typeof parsed.platform === "string" &&
    typeof parsed.arch === "string" &&
    typeof parsed.appRoot === "string" &&
    typeof parsed.runtimeStamp === "string"
  );
};

const readJson = (file: string): StellaAotBuild | null => {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/** The newest build (`current.json`). */
export const readRuntimeAotBuild = (stellaRoot: string): StellaAotBuild | null =>
  readJson(path.join(runtimeAotDir(stellaRoot), "current.json"));

/** The record of one executable of this checkout's builds. */
export const readAotBuildOf = (stellaRoot: string, exePath: string): StellaAotBuild | null => {
  if (!isRuntimeAotExe(stellaRoot, exePath)) return null;
  const record = readJson(`${exePath.replace(/\.exe$/i, "")}.json`);
  return record && record.file === path.basename(exePath) ? record : null;
};

export const runtimeAotDisabled = (): boolean =>
  process.env.STELLA_RUNTIME_AOT === "0" ||
  process.env.STELLA_RUNTIME_FROM_SOURCE === "1" ||
  process.env.STELLA_RUNTIME_BYTECODE === "0";

const failedMarker = (stellaRoot: string, id: string, role: StellaAotRole) =>
  path.join(runtimeAotDir(stellaRoot), `failed-${role === "host" ? "host-" : ""}${id.slice(0, 16)}`);

export const runtimeAotFailedMarkerPath = (stellaRoot: string, id: string, role: StellaAotRole = "worker") =>
  failedMarker(stellaRoot, id, role);

/** This build is not used again for `role` (its process could not start, or it could not be built). */
export const markRuntimeAotFailed = (stellaRoot: string, id: string, why: string, role: StellaAotRole = "worker"): void => {
  try {
    mkdirSync(runtimeAotDir(stellaRoot), { recursive: true });
    writeFileSync(failedMarker(stellaRoot, id, role), `${new Date().toISOString()} ${why}\n`);
  } catch {
    // Best effort: the next start tries it again.
  }
};

const realPath = (file: string): string => {
  try {
    return realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
};

export type RuntimeAotVerdict =
  | { readonly usable: true; readonly exePath: string; readonly stamp: string; readonly id: string }
  | { readonly usable: false; readonly reason: string; readonly stamp: string | null };

/** Whether `build` may run as `role` here (platform, checkout, files, failures); not the sources. */
export const aotBuildRunsHere = (
  stellaRoot: string,
  build: StellaAotBuild,
  role: StellaAotRole,
): { ok: true; exePath: string } | { ok: false; reason: string } => {
  if (build.platform !== process.platform || build.arch !== process.arch) return { ok: false, reason: "platform" };
  if (realPath(build.appRoot) !== realPath(stellaRoot)) return { ok: false, reason: "moved" };
  const exePath = path.join(runtimeAotDir(stellaRoot), build.file);
  if (!existsSync(exePath)) return { ok: false, reason: "files" };
  if (existsSync(failedMarker(stellaRoot, build.id, role))) return { ok: false, reason: "failed" };
  return { ok: true, exePath };
};

/** Whether this path is an executable of this checkout's AOT builds. */
export const isRuntimeAotExe = (stellaRoot: string, file: string): boolean =>
  path.dirname(path.resolve(file)) === runtimeAotDir(stellaRoot) &&
  AOT_EXE_NAME.test(path.basename(file));

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Deletes builds other than the newest and those a live process holds
 * (`.held-<file>-<pid>`, written by the host), with their records, their UI
 * files under `uiDir` and leftover build folders (but `keep`). A worker
 * doesn't hold its file: Linux and macOS keep a running executable's pages
 * after it is deleted, and Windows refuses, so the next prune tries again.
 * Skipped while another build runs, since it moves its executable in first.
 */
export const pruneAotBuilds = (stellaRoot: string, uiDir: string, keep: string[] = []): void => {
  const dir = runtimeAotDir(stellaRoot);
  const lock = path.join(dir, ".build.lock");
  try {
    if (existsSync(lock) && JSON.parse(readFileSync(lock, "utf8"))?.pid !== process.pid) return;
  } catch {
    return;
  }
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const held = new Set<string>([readRuntimeAotBuild(stellaRoot)?.file ?? ""]);
  for (const name of names) {
    const match = /^\.held-(stella-[0-9a-f]{16}(?:\.exe)?)-(\d+)$/.exec(name);
    if (!match) continue;
    if (pidAlive(Number(match[2]))) held.add(match[1]!);
    else rmSync(path.join(dir, name), { force: true });
  }
  const keepUi = new Set<string>();
  for (const name of names) {
    if (!AOT_EXE_NAME.test(name)) {
      if (/^\.(?:build|entry)-\d+$/.test(name) && !keep.includes(name) && !pidAlive(Number(name.split("-")[1]))) {
        rmSync(path.join(dir, name), { recursive: true, force: true });
      }
      continue;
    }
    const record = path.join(dir, `${name.replace(/\.exe$/i, "")}.json`);
    if (held.has(name)) {
      const ui = readJson(record)?.host?.ui?.file;
      if (ui) keepUi.add(path.dirname(ui));
      continue;
    }
    try {
      rmSync(path.join(dir, name), { force: true });
      rmSync(record, { force: true });
    } catch {
      // Still running (Windows): the next prune tries again.
    }
  }
  let uiNames: string[] = [];
  try {
    uiNames = readdirSync(uiDir);
  } catch {}
  for (const name of uiNames) {
    const folder = path.join(uiDir, name);
    if (!keepUi.has(folder)) rmSync(folder, { recursive: true, force: true });
  }
};

/** The runtime stamp of the AOT build this worker runs, when it runs one. */
export const runningRuntimeAotStamp = (): string | null => {
  const stamp = process.env[RUNTIME_AOT_STAMP_ENV]?.trim();
  if (!stamp || !/^[0-9a-f]{64}$/.test(stamp)) return null;
  return isStellaAotExecutable() ? stamp : null;
};

export const isCompiledExecutable = isStellaAotExecutable;

// --- The compiler ----------------------------------------------------------

/** This computer's key in the launcher manifest (`linux-x64`, `darwin-arm64`, `win-x64`, …). */
export const launcherPlatformKey = (): string => {
  const os = process.platform === "win32" ? "win" : process.platform;
  return `${os}-${process.arch}`;
};

const supportCache = new Map<string, boolean>();

/** Whether this Bun can build an in-place AOT executable that loads code from disk. */
export const bunSupportsInPlaceAot = (bun: string): boolean => {
  let key = bun;
  try {
    const stat = statSync(bun);
    key = `${path.resolve(bun)}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return false;
  }
  const cached = supportCache.get(key);
  if (cached !== undefined) return cached;
  let supported = false;
  try {
    const probe = spawnSync(bun, ["build", "--help"], {
      encoding: "utf8",
      timeout: 15_000,
      windowsHide: true,
      env: { ...process.env, BUN_BE_BUN: "1" },
    });
    const help = `${probe.stdout ?? ""}${probe.stderr ?? ""}`;
    supported =
      help.includes("--aot") &&
      help.includes("--compile-in-place") &&
      help.includes("--aot-allow-code-from-disk");
  } catch {
    supported = false;
  }
  supportCache.set(key, supported);
  return supported;
};
