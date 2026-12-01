// The host on Stella's AOT executable (node-shared/shared/stella-aot.ts), the one the runtime
// worker runs too: two processes mapping one file, so the OS shares Bun and the compiled code
// between them. The engine starts the host on the launcher's Bun (`bun host/main.tsx`); when a
// build matches the host's sources, main.tsx replaces that Bun with the executable in the same
// process (`execve`: same PID, the engine's bridge fds, process group and parent-death signal).
// The executable runs the host as `STELLA_AOT_ROLE=host` and points `process.execPath` back at the
// launcher's Bun, so what the host starts (the UI builder, scripts, tools) runs as before.
//
// A host that started from a build and died before it drew its first frame marks the build failed
// for the host, and the next start runs the sources. Windows has no `execve`: its host stays on Bun.

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  aotBuildRunsHere,
  bunSupportsInPlaceAot,
  markRuntimeAotFailed,
  pruneAotBuilds,
  readRuntimeAotBuild,
  runtimeAotDir,
  runtimeAotDisabled,
  STELLA_AOT_ROLE_ENV,
} from "@stella/node-shared/shared/stella-aot";
import { runningAotExecutable } from "@stella/node-shared/shared/bun-executable";
import { hostPartFresh, UI_AOT_DIR, type HostAotPart } from "./host-aot-sources";
import { uiBuildMode } from "./ui-mode";

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");
const DIR = runtimeAotDir(REPO_ROOT);
const STARTING = ".host-starting-";

/** Whether the host may run from an AOT build: production UI (the executable's React), not turned off, not Windows. */
export const hostAotWanted = (): boolean =>
  process.platform !== "win32" &&
  process.env.STELLA_RUNE_AOT !== "0" &&
  !runtimeAotDisabled() &&
  uiBuildMode() === "production";

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** A host that started from a build and died before its grace period ended marks that build failed for the host. */
const reapFailedStarts = () => {
  let names: string[];
  try {
    names = readdirSync(DIR);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(STARTING)) continue;
    const file = path.join(DIR, name);
    try {
      const { pid, id } = JSON.parse(readFileSync(file, "utf8")) as { pid: number; id: string };
      if (pidAlive(pid) && pid !== process.pid) continue;
      markRuntimeAotFailed(REPO_ROOT, id, "host did not start", "host");
    } catch {}
    rmSync(file, { force: true });
  }
};

/** The build the host should run from, when there is one for it. */
async function hostAotTarget(): Promise<{ exePath: string; id: string } | null> {
  if (!hostAotWanted()) return null;
  reapFailedStarts();
  const build = readRuntimeAotBuild(REPO_ROOT);
  if (!build?.host) return null;
  const here = aotBuildRunsHere(REPO_ROOT, build, "host");
  if (!here.ok) return null;
  if (!(await hostPartFresh(REPO_ROOT, build as { host: HostAotPart }, true))) return null;
  return { exePath: here.exePath, id: build.id };
}

/** The engine's bridge (host/ELEMENTS.md): Bun makes the descriptors it inherits close-on-exec, and these must survive. */
const BRIDGE_FDS = [4, 5];
/** `ioctl(fd, FIONCLEX)` clears close-on-exec (not `fcntl`: variadic, which FFI can't call on Apple silicon). */
const FIONCLEX = process.platform === "darwin" ? 0x20006602 : 0x5450;

/** `execve(2)` through libc; returns only when it failed. */
function execve(file: string, argv: string[], env: Record<string, string | undefined>): string {
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
    execve: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    ioctl: { args: [FFIType.i32, FFIType.u64], returns: FFIType.i32 },
  });
  for (const fd of BRIDGE_FDS) libc.symbols.ioctl(fd, FIONCLEX);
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
  const argvArray = array(argv);
  const envArray = array(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined).map(([key, value]) => `${key}=${value}`));
  const result = libc.symbols.execve(ptr(cString(file)), ptr(argvArray), ptr(envArray));
  libc.close();
  return `execve returned ${result}`;
}

/**
 * On the launcher's Bun: replaces this process with the AOT executable when a build matches the
 * host's sources. Returns (and the host runs on Bun) when there is none or it could not start.
 */
export async function startHostAot(): Promise<void> {
  const target = await hostAotTarget().catch(() => null);
  if (!target) return;
  const marker = path.join(DIR, `${STARTING}${process.pid}`);
  try {
    writeFileSync(marker, JSON.stringify({ pid: process.pid, id: target.id }));
  } catch {
    return;
  }
  const failure = execve(target.exePath, [target.exePath, ...process.argv.slice(2)], {
    ...process.env,
    [STELLA_AOT_ROLE_ENV]: "host",
    STELLA_BUN_PATH: process.env.STELLA_BUN_PATH || process.execPath,
  });
  rmSync(marker, { force: true });
  markRuntimeAotFailed(REPO_ROOT, target.id, failure, "host");
  console.error(`[host] could not start the AOT build (${failure}); running the sources`);
}

/** In the executable: holds its file while the host runs, so a newer build doesn't remove it. */
export function hostAotStarted(): void {
  const exe = runningAotExecutable();
  if (!exe) return;
  const held = path.join(DIR, `.held-${path.basename(exe)}-${process.pid}`);
  try { writeFileSync(held, ""); } catch {}
  // Builds this host replaced, now that it holds its own.
  setTimeout(() => pruneAotBuilds(REPO_ROOT, UI_AOT_DIR), 15_000).unref();
  process.once("exit", () => {
    hostAotReady();
    rmSync(held, { force: true });
  });
}

/** The host drew its first frame from the build: it started. */
export function hostAotReady(): void {
  if (runningAotExecutable()) rmSync(path.join(DIR, `${STARTING}${process.pid}`), { force: true });
}

/**
 * After boot: asks for a build when the host could run from one but the newest doesn't hold the
 * host as its sources are now, or holds an older UI boot bundle. The build runs in the
 * background at low priority (runtime/host/runtime-bytecode-build.ts) and the next start uses it.
 * Returns false when this Bun can't build one, so the caller keeps the host bundle current instead.
 */
export async function requestHostAotBuildIfStale(): Promise<boolean> {
  if (!hostAotWanted()) return false;
  // In the executable `process.execPath` is the launcher's Bun too.
  const bun = process.env.STELLA_BUN_PATH || process.execPath;
  if (!runningAotExecutable() && !(await new Promise<boolean>((resolve) => setImmediate(() => resolve(bunSupportsInPlaceAot(bun)))))) return false;
  const build = readRuntimeAotBuild(REPO_ROOT);
  if (build?.host && existsSync(path.join(DIR, build.file)) && (await hostPartFresh(REPO_ROOT, build as { host: HostAotPart }))) return true;
  const { requestRuntimeBytecodeBuild } = await import("@stella/runtime/host/remote");
  requestRuntimeBytecodeBuild({ stellaRoot: REPO_ROOT, bunBinaryPath: bun, reason: build?.host ? "host-changed" : "host-missing", force: true, delayMs: 5_000 });
  return true;
}
