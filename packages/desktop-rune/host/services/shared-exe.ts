// The host on Stella's one executable (packages/runtime/kernel/shared/runtime-aot.ts): the engine
// starts the host from the AOT-compiled file the runtime worker runs (engine/src/main.rs
// `shared_exe`), so the two processes map one file and share its clean pages, and the host's boot
// bundles compiled into it run from the file instead of source and bytecode read into memory.
//
// That file is a snapshot of the tree. The host stays on it only while it holds the tree as it is
// now (the worker part's stamp matches) and the host boots from a current boot bundle: the bundles'
// code then resolves nothing that was compiled from older files. Otherwise (`leaveSharedExe`) the
// host continues on Bun exactly as before: on Linux and macOS the process becomes Bun (`execve`:
// same PID, bridge fds, process group); Windows has no `execve`, so Bun runs the host as this
// process's child on the same pipes and this one only waits for it.
//
// Node built-ins only at load: main.tsx loads this before the host bundle, on a first install
// before the workspace packages are linked.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setPriority } from "node:os";
import path from "node:path";
import { dlopen, FFIType, ptr } from "bun:ffi";

type SharedExe = { readonly exePath: string; readonly stamp: string; readonly fresh: boolean };

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");
const DIR = path.join(REPO_ROOT, "packages", "desktop", "dist", "runtime-aot");

/** The executable this host runs from (set by its compiled entry), or null on Bun. */
export const sharedExe = (): SharedExe | null => {
  const value = (globalThis as Record<string, unknown>).__stellaSharedExe as SharedExe | undefined;
  return value && typeof value.exePath === "string" && typeof value.stamp === "string" ? value : null;
};

const plainName = (exePath: string) => path.basename(exePath).replace(/\.exe$/i, "");

/**
 * Holds the file while this host runs (`heldRuntimeAotExecutables`): builds and worker starts
 * leave it in place, so a restarted worker still maps the host's file.
 */
export function holdSharedExe(): void {
  const exe = sharedExe();
  if (!exe) return;
  const marker = path.join(DIR, `.held-${path.basename(exe.exePath)}-${process.pid}`);
  try { writeFileSync(marker, ""); } catch {}
  // Markers of hosts that ended without their exit handler (a kill) go now, not at the next build.
  void import("@stella/node-shared/shared/shared-exe").then((shared) => shared.heldRuntimeAotExecutables(DIR)).catch(() => {});
  process.once("exit", (code) => {
    try { rmSync(marker, { force: true }); } catch {}
    // Quitting on purpose before the UI rendered (a second launch handing its request to the
    // running Stella) is no failed start: this engine's start marker goes too.
    if (code === 0 && !started) {
      const tried = path.join(DIR, `.host-try-${plainName(exe.exePath)}`);
      try { if (readFileSync(tried, "utf8").trim() === String(process.ppid)) rmSync(tried, { force: true }); } catch {}
    }
  });
}

let started = false;

/** The host started from the file and rendered its UI: the engine's start marker goes (`.host-try-<file>`). */
export function sharedExeStarted(): void {
  started = true;
  const exe = sharedExe();
  if (exe) rmSync(path.join(DIR, `.host-try-${plainName(exe.exePath)}`), { force: true });
}

/** The next start stays on Bun (engine/src/main.rs `shared_exe`) and the build is redone. */
const markStale = (exe: SharedExe) => {
  try { writeFileSync(path.join(DIR, `.host-stale-${plainName(exe.exePath)}`), ""); } catch {}
};

/** Bridge fds the engine hands the host (host/ELEMENTS.md) and the launcher's channel on 3: they survive `execve`. */
const INHERITED_FDS = [3, 4, 5];
/** `ioctl(fd, FIONCLEX)` clears close-on-exec (not `fcntl`: variadic, which FFI can't call on Apple silicon). */
const FIONCLEX = process.platform === "darwin" ? 0x20006602 : 0x5450;

function execve(file: string, argv: string[], env: Record<string, string | undefined>): string {
  const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
    execve: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    ioctl: { args: [FFIType.i32, FFIType.u64], returns: FFIType.i32 },
  });
  for (const fd of INHERITED_FDS) libc.symbols.ioctl(fd, FIONCLEX);
  const keep: Buffer[] = [];
  const cString = (value: string) => {
    const buffer = Buffer.from(`${value}\0`, "utf8");
    keep.push(buffer);
    return buffer;
  };
  const array = (values: string[]) => {
    const pointers = new BigUint64Array(values.length + 1);
    values.forEach((value, i) => (pointers[i] = BigInt(ptr(cString(value)))));
    return pointers;
  };
  const entries = Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined);
  const result = libc.symbols.execve(ptr(cString(file)), ptr(array(argv)), ptr(array(entries.map(([key, value]) => `${key}=${value}`))));
  libc.close();
  return `execve returned ${result}`;
}

/**
 * Continues this host on Bun (see the top); never returns. `why` goes to the host log. Without a
 * Bun to continue on, it stays on the executable.
 */
export async function leaveSharedExe(why: string): Promise<void> {
  const exe = sharedExe();
  const named = process.env.STELLA_BUN_PATH || "bun";
  const bun = path.isAbsolute(named) ? named : (Bun.which(named) ?? named);
  if (!exe) return;
  // Whatever happens below, the next start begins on Bun until a new build.
  markStale(exe);
  if (!path.isAbsolute(bun) || !existsSync(bun) || path.resolve(bun) === path.resolve(exe.exePath)) {
    console.error(`[host] ${why}, and there is no Bun to continue on (${named}): staying on ${path.basename(exe.exePath)}`);
    return;
  }
  console.error(`[host] continuing on Bun: ${why}`);
  // It did start from the file: that is no reason to keep the next start off it.
  sharedExeStarted();
  const argv = [bun, ...process.argv.slice(1)];
  if (process.platform !== "win32") {
    let failure: string;
    try {
      failure = execve(bun, argv, process.env);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    console.error(`[host] could not continue on Bun (${failure}); staying on ${path.basename(exe.exePath)}`);
    return;
  }
  const child = spawn(bun, argv.slice(1), { stdio: "inherit", env: process.env, windowsHide: true });
  const spawned = await new Promise<boolean>((resolve) => {
    child.once("spawn", () => resolve(true));
    child.once("error", (error) => {
      console.error(`[host] could not start Bun (${error.message}); staying on ${path.basename(exe.exePath)}`);
      resolve(false);
    });
  });
  if (!spawned) return;
  // The engine ends the host by ending this process: Bun's host goes with it (a job object that
  // holds that one process; what it starts leaves the job, as it would under the engine).
  if (child.pid) bindToThisProcess(child.pid);
  const code = await new Promise<number>((resolve) => child.once("exit", (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0))));
  process.exit(code);
}

/** Windows: ends process `pid` when this one ends, however it ends (`KILL_ON_JOB_CLOSE`). */
function bindToThisProcess(pid: number): void {
  try {
    const kernel32 = dlopen("kernel32.dll", {
      CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
      SetInformationJobObject: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
      AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    const job = kernel32.symbols.CreateJobObjectW(null, null);
    if (!job) throw new Error("CreateJobObjectW failed");
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (144 bytes on 64-bit Windows); LimitFlags at 16.
    const info = new Uint8Array(144);
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK = 0x1000;
    new DataView(info.buffer).setUint32(16, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, true);
    const JobObjectExtendedLimitInformation = 9;
    if (!kernel32.symbols.SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr(info), info.byteLength)) throw new Error("SetInformationJobObject failed");
    const PROCESS_SET_QUOTA = 0x0100;
    const PROCESS_TERMINATE = 0x0001;
    const handle = kernel32.symbols.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
    if (!handle) throw new Error("OpenProcess failed");
    const assigned = kernel32.symbols.AssignProcessToJobObject(job, handle);
    kernel32.symbols.CloseHandle(handle);
    if (!assigned) throw new Error("AssignProcessToJobObject failed");
    // The job handle stays open for this process's life: closing it (this process ending) ends Bun.
  } catch (error) {
    console.error(`[host] Bun's host won't end with this process: ${error instanceof Error ? error.message : String(error)}`);
  }
}


/**
 * At quit or relaunch: when the tree no longer is the one the published executable was built
 * from (an update moved it, an edit since the last build), the next start shouldn't begin on the
 * executable only to continue on Bun: `.host-stale-<file>` keeps the engine's next start on Bun.
 */
export function noteSharedExeStale(): void {
  // The stamp code comes with the workspace packages (`requestSharedExeBuild` loads it after the
  // app is hydrated); before that there is nothing to judge with.
  if (!sourceStamp) return;
  try {
    const record = JSON.parse(readFileSync(path.join(DIR, "current.json"), "utf8")) as { file?: unknown; stamp?: unknown; host?: unknown };
    if (!record.host || typeof record.file !== "string" || typeof record.stamp !== "string") return;
    if (sourceStamp(REPO_ROOT) !== record.stamp) writeFileSync(path.join(DIR, `.host-stale-${plainName(record.file)}`), "");
  } catch {
    // No build, or none to judge: the executable's own check stays.
  }
}

// ------------------------------------------------------------------ keeping the file current

let sourceStamp: ((root: string) => string) | null = null;

const BUILD_SETTLE_MS = 20_000;
let buildTimer: ReturnType<typeof setTimeout> | null = null;
let building = false;

/**
 * After the host's or the UI's boot bundle changed (or after boot): rebuilds the executable in the
 * background, at low priority, when it doesn't hold the current boot bundles, so the next start
 * runs them compiled. The builder skips a build that is already current and takes a lock.
 */
export function requestSharedExeBuild(reason: string): void {
  // STELLA_AOT_HOST=0: no host part (build-worker-aot.mjs); the worker's own builds keep its part current.
  if (process.env.STELLA_RUNTIME_AOT === "0" || process.env.STELLA_RUNTIME_BYTECODE === "0" || process.env.STELLA_AOT_HOST === "0") return;
  if (buildTimer) clearTimeout(buildTimer);
  buildTimer = setTimeout(() => {
    buildTimer = null;
    runSharedExeBuild(reason).catch((error) => console.error(`[host] one executable not built for ${reason}: ${error instanceof Error ? error.message : String(error)}`));
  }, BUILD_SETTLE_MS);
  buildTimer.unref();
}

async function runSharedExeBuild(reason: string): Promise<void> {
  if (building) return requestSharedExeBuild(reason);
  const script = path.join(REPO_ROOT, "packages", "runtime", "scripts", "build-worker-aot.mjs");
  const bun = process.env.STELLA_BUN_PATH || process.execPath;
  if (!existsSync(script) || !existsSync(bun)) return;
  // The builder needs the packages, which a first install is still installing behind the app bundle.
  const hydration = await import("@stella/node-shared/integrations/app-hydration");
  await hydration.waitForAppHydration().catch(() => undefined);
  const [{ currentHostBootFiles, hostPartCurrent, readSharedExeRecord }, stamps] = await Promise.all([
    import("@stella/node-shared/shared/shared-exe"),
    import("@stella/node-shared/shared/runtime-source-stamp"),
  ]);
  sourceStamp = stamps.computeRuntimeSourceStamp;
  if (!currentHostBootFiles(REPO_ROOT) || hostPartCurrent(REPO_ROOT, readSharedExeRecord(REPO_ROOT))) return;
  building = true;
  const startedAt = Date.now();
  try {
    const child = spawn(bun, [script], { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, STELLA_BUN_PATH: bun }, windowsHide: true });
    try { if (child.pid) setPriority(child.pid, 10); } catch {}
    let err = "";
    child.stderr?.on("data", (chunk) => { if (err.length < 4000) err += chunk; });
    let out = "";
    child.stdout?.on("data", (chunk) => { out = (out + chunk).slice(-2000); });
    const code = await new Promise<number | null>((resolve) => {
      child.once("close", (exitCode) => resolve(exitCode)); // after its output is read
      child.once("error", () => resolve(null));
    });
    const now = readSharedExeRecord(REPO_ROOT);
    // Exit 0 without a current host part: the builder skipped, and says why ("busy": another build, the
    // worker's own, holds the lock and makes the host part).
    const skipped = /not built: (\S+)/.exec(out)?.[1];
    const outcome =
      code !== 0 ? `not built (exit ${code})${err ? `: ${err.trim().slice(-400)}` : ""}`
      : hostPartCurrent(REPO_ROOT, now) ? `built (${now?.file})`
      : skipped === "busy" ? "left to the build in progress"
      : `skipped (${skipped ?? "nothing to build"})`;
    console.error(`[host] one executable ${outcome} for ${reason} in ${Date.now() - startedAt} ms`);
  } finally {
    building = false;
  }
}

