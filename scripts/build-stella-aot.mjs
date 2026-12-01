#!/usr/bin/env bun
/**
 * Build Stella as one in-place AOT executable that both of its Bun processes
 * run, the Rune host and the runtime worker, as two processes (see
 * packages/node-shared/shared/stella-aot.ts for the design).
 *
 *   bun scripts/build-stella-aot.mjs [--force] [--check]
 *
 * Run by packages/runtime/scripts/build-worker-bytecode.mjs, which builds the worker's bytecode bundle
 * instead when this cannot build (a Bun without in-place AOT, or it failed).
 * Never touches an executable a running process was started from: a new
 * build is published by moving `current.json`.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeRuntimeSourceStamp } from "../packages/runtime/kernel/shared/runtime-bytecode.ts";
import {
  bunSupportsInPlaceAot,
  checkRuntimeAot,
  markRuntimeAotFailed,
  pruneAotBuilds,
  readRuntimeAotBuild,
  RUNTIME_AOT_FORMAT,
  runtimeAotDir,
  runtimeAotDisabled,
  runtimeAotExeName,
  runtimeAotFailedMarkerPath,
} from "../packages/runtime/kernel/shared/runtime-aot.ts";
import { hostAotSources, hostPartFresh, UI_AOT_DIR } from "../packages/desktop-rune/host/services/host-aot-sources.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");
const outDir = runtimeAotDir(repoRoot);
const lockPath = path.join(outDir, ".build.lock");
const LOCK_STALE_MS = 15 * 60_000;
const COMPILE_TIMEOUT_MS = 12 * 60_000;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const WORKER_ENTRY = path.join(repoRoot, "packages", "runtime", "worker", "entry.ts");
const HOST_ENTRIES = ["host/main.tsx", "host/app.tsx"].map((file) => path.join(repoRoot, "packages", "desktop-rune", file));

// Native addons and modules resolved at runtime stay outside, as in the bytecode build.
const EXTERNALS = [
  "electron",
  "undici",
  "esbuild",
  "@silvia-odwyer/photon-node",
  "mac-screen-capture-permissions",
  "uiohook-napi",
];

const writeAtomic = (file, contents) => {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, contents);
  renameSync(temp, file);
};

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};

const takeLock = () => {
  mkdirSync(outDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      closeSync(fd);
      return true;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let holder = null;
      try {
        holder = JSON.parse(readFileSync(lockPath, "utf8"));
      } catch {
        // Half-written or unreadable: judge it by age.
      }
      const age = Date.now() - (holder?.at ?? statSync(lockPath).mtimeMs);
      if (holder?.pid && pidAlive(holder.pid) && age < LOCK_STALE_MS) return false;
      rmSync(lockPath, { force: true });
    }
  }
  return false;
};

const releaseLock = () => {
  try {
    const holder = JSON.parse(readFileSync(lockPath, "utf8"));
    if (holder?.pid === process.pid) unlinkSync(lockPath);
  } catch {
    // Already gone.
  }
};

// --- The compiler ------------------------------------------------------------

/**
 * The Bun to compile with: STELLA_RUNTIME_AOT_BUN, else the runtime's own Bun
 * (the launcher's, which the executable then shares everything with). Null
 * when it cannot build in-place AOT executables.
 */
export const resolveAotCompiler = ({ bunBinaryPath } = {}) => {
  const explicit = process.env.STELLA_RUNTIME_AOT_BUN?.trim();
  if (explicit) return bunSupportsInPlaceAot(explicit) ? explicit : null;
  const runtimeBun = bunBinaryPath?.trim() || process.env.STELLA_BUN_PATH?.trim() || process.execPath;
  return bunSupportsInPlaceAot(runtimeBun) ? runtimeBun : null;
};

// --- The build ---------------------------------------------------------------

/**
 * Every source module of a graph, as absolute paths with the entries first:
 * each becomes an entry point, so each keeps its own path in the executable
 * and code loaded from disk links to it instead of loading a second copy.
 * `inputs` are every file it read, installed packages included.
 */
const listModules = async (entries, what) => {
  const result = await Bun.build({
    entrypoints: entries,
    target: "bun",
    metafile: true,
    external: [...EXTERNALS, "*.node"],
    throw: false,
  });
  if (!result.success || !result.metafile) {
    throw new Error(
      `listing the ${what}'s modules failed:\n${result.logs.map((entryLog) => entryLog.message ?? String(entryLog)).join("\n")}`,
    );
  }
  const modules = new Set(entries);
  const inputs = new Set(entries);
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input.includes("\0") || /^[a-z-]+:/i.test(input)) continue;
    for (const candidate of [path.resolve(input), path.resolve(repoRoot, input)]) {
      if (existsSync(candidate)) {
        inputs.add(candidate);
        if (SOURCE_FILE.test(candidate)) modules.add(candidate);
        break;
      }
    }
  }
  return { modules: [...modules], inputs: [...inputs] };
};

/**
 * The executable's main module: it runs the host when the host started it
 * (`STELLA_AOT_ROLE=host`, host/services/host-aot.ts), else the worker, each
 * from its own entry, so `process.argv[1]` is the entry it runs as. The UI's
 * compiled boot bundle is required by its literal path, which is how a
 * compiled-in file is found.
 */
const dispatcherSource = (ui) => `// Generated by scripts/build-stella-aot.mjs.
const role = process.env.STELLA_AOT_ROLE;
delete process.env.STELLA_AOT_ROLE;
globalThis.__stellaAotExe = process.execPath;
if (role === "host") {
  globalThis.__stellaAotUi = ${ui ? `{ cache: ${JSON.stringify(ui.cache)}, file: ${JSON.stringify(ui.file)}, load: () => require(${JSON.stringify(ui.file)}) }` : "null"};
  // What the host starts (the UI builder, scripts, tools) runs on the launcher's Bun.
  const bun = process.env.STELLA_BUN_PATH;
  if (bun) Object.defineProperty(process, "execPath", { value: bun, configurable: true, writable: true, enumerable: true });
  process.argv[1] = ${JSON.stringify(HOST_ENTRIES[0])};
  await import(${JSON.stringify(HOST_ENTRIES[0])});
} else {
  process.argv[1] = ${JSON.stringify(WORKER_ENTRY)};
  await import(${JSON.stringify(WORKER_ENTRY)});
}
`;

const compile = (compiler, modules, outfile, log) =>
  new Promise((resolve, reject) => {
    // The modules go in through a bunfig.toml in a folder of its own: as
    // arguments they overflow Windows' command line, and `--config` drops them.
    const configDir = mkdtempSync(path.join(os.tmpdir(), "stella-aot-"));
    const toml = `[bundle]\nentryPoints = [\n${modules.map((file) => `  ${JSON.stringify(file)},`).join("\n")}\n]\n`;
    writeFileSync(path.join(configDir, "bunfig.toml"), toml);
    const args = [
      "build",
      "--compile",
      "--aot",
      "--compile-in-place",
      "--aot-allow-code-from-disk",
      ...[...EXTERNALS, "*.node"].flatMap((name) => ["--external", name]),
      "--outfile",
      outfile,
    ];
    const child = spawn(compiler, args, {
      cwd: configDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, BUN_BE_BUN: "1", NO_COLOR: "1" },
      windowsHide: true,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill(), COMPILE_TIMEOUT_MS);
    const done = (error, value) => {
      clearTimeout(timer);
      rmSync(configDir, { recursive: true, force: true });
      if (error) reject(error);
      else resolve(value);
    };
    child.once("error", (error) => done(error));
    child.once("exit", (code, signal) => {
      const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
      if (code !== 0) {
        done(new Error(`AOT compile exited ${code ?? signal}:\n${plain.slice(-4000)}`));
        return;
      }
      const bundled = Number.parseInt(/bundle\s+([\d,]+)\s+modules?/.exec(plain)?.[1]?.replace(/,/g, "") ?? "0", 10);
      // A compiler that took none of the entry points builds an empty
      // executable that exits at once: refuse it here, not at spawn.
      if (!(bundled >= modules.length)) {
        done(new Error(`AOT compile bundled ${bundled} modules of ${modules.length} listed:\n${plain.slice(-2000)}`));
        return;
      }
      log(
        plain
          .split("\n")
          .filter((line) => /^\s*\[[\d.]+m?s\]\s+(?:bundle|check|compile)\b/.test(line))
          .map((line) => line.trim().replace(/\s+/g, " "))
          .join(" | "),
      );
      done(null, { bundled });
    });
  });

/** Runs an executable as plain Bun (`BUN_BE_BUN=1`) and reports whether it exited 0. */
const runOnce = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(file, args, { env: { ...process.env, BUN_BE_BUN: "1" }, stdio: "ignore", windowsHide: true });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: error.message, ms: Date.now() - startedAt });
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, detail: signal ?? `exit ${code}`, ms: Date.now() - startedAt });
    });
  });

const compilerRevision = (compiler) =>
  new Promise((resolve) => {
    const child = spawn(compiler, ["--revision"], { env: { ...process.env, BUN_BE_BUN: "1" }, windowsHide: true });
    let out = "";
    child.stdout?.on("data", (chunk) => (out += chunk));
    child.once("exit", () => resolve(out.trim() || "unknown"));
    child.once("error", () => resolve("unknown"));
  });

/**
 * Builds the executable when it is stale for either process. Returns
 * `{ built }`, or `{ built: false, reason }`; `reason: "unsupported"` means
 * this Bun cannot build one, and the caller builds the bytecode bundle instead.
 */
export const buildStellaAot = async ({ force = false, log = () => {}, bunBinaryPath } = {}) => {
  const startedAt = Date.now();
  if (runtimeAotDisabled()) return { built: false, reason: "disabled" };
  const compiler = resolveAotCompiler({ bunBinaryPath });
  if (!compiler) return { built: false, reason: "unsupported" };
  const runtimeStamp = computeRuntimeSourceStamp(repoRoot);
  const current = readRuntimeAotBuild(repoRoot);
  const workerFresh = checkRuntimeAot(repoRoot, runtimeStamp).usable;
  if (!force && workerFresh && current && (await hostPartFresh(repoRoot, current))) return { built: false, reason: "fresh" };
  if (!takeLock()) return { built: false, reason: "busy" };
  const stagingDir = path.join(outDir, `.build-${process.pid}`);
  const entryDir = path.join(outDir, `.entry-${process.pid}`);
  try {
    rmSync(stagingDir, { recursive: true, force: true });
    mkdirSync(stagingDir, { recursive: true });
    const [worker, hostGraph] = await Promise.all([
      listModules([WORKER_ENTRY], "worker"),
      listModules(HOST_ENTRIES, "host").catch((error) => {
        log(`building without the host: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }),
    ]);
    const host = hostGraph ? await hostAotSources(repoRoot, hostGraph.inputs) : null;
    const compilerVersion = await compilerRevision(compiler);
    const id = createHash("sha256")
      .update(JSON.stringify({ runtimeStamp, host: host && { stamps: host.stamps, ui: host.ui?.cache ?? null }, compilerVersion, compiler: realpathSync.native(compiler), format: RUNTIME_AOT_FORMAT }))
      .digest("hex");
    if (!force && existsSync(runtimeAotFailedMarkerPath(repoRoot, id))) return { built: false, reason: "failed" };
    rmSync(entryDir, { recursive: true, force: true });
    mkdirSync(entryDir, { recursive: true });
    const dispatcher = path.join(entryDir, "stella-aot-main.mjs");
    writeFileSync(dispatcher, dispatcherSource(host?.ui ?? null));
    const modules = [...new Set([dispatcher, ...worker.modules, ...(hostGraph?.modules ?? []), ...(host?.ui ? [host.ui.file] : [])])];
    const file = runtimeAotExeName(id);
    const staged = path.join(stagingDir, file);
    let bundled;
    try {
      ({ bundled } = await compile(compiler, modules, staged, log));
    } catch (error) {
      markRuntimeAotFailed(repoRoot, id, "build failed");
      throw error;
    }
    // Sources that moved while building make this build a mix: drop it.
    if (computeRuntimeSourceStamp(repoRoot) !== runtimeStamp) {
      return { built: false, reason: "source-changed-during-build" };
    }
    if (host && !(await hostPartFresh(repoRoot, { host: { stamps: host.stamps, ui: null, mode: "production" } }, true))) {
      return { built: false, reason: "source-changed-during-build" };
    }
    const target = path.join(outDir, file);
    try {
      renameSync(staged, target);
    } catch (error) {
      // The same build already in place (and running, on Windows) stays.
      if (!existsSync(target)) throw error;
    }
    // Run the new executable once before publishing it. That proves it starts
    // here, and it pays the first-launch malware scan (about 1 s for a fresh
    // ad-hoc-signed file on macOS, also scanned by Defender on Windows) in
    // this background build instead of at the next start; the verdict is
    // cached for the file.
    const warmup = await runOnce(target, ["--version"], 120_000);
    if (!warmup.ok) {
      markRuntimeAotFailed(repoRoot, id, `executable did not start (${warmup.detail})`);
      return { built: false, reason: "failed" };
    }
    log(`first launch ${warmup.ms}ms`);
    const record = {
      format: RUNTIME_AOT_FORMAT,
      id,
      file,
      platform: process.platform,
      arch: process.arch,
      appRoot: realpathSync.native(repoRoot),
      compilerVersion,
      compilerPath: compiler,
      modules: bundled,
      builtAt: new Date().toISOString(),
      runtimeStamp,
      host: host ? { stamps: host.stamps, ui: host.ui, mode: "production" } : null,
    };
    const json = `${JSON.stringify(record, null, 2)}\n`;
    writeAtomic(path.join(outDir, `${file.replace(/\.exe$/i, "")}.json`), json);
    writeAtomic(path.join(outDir, "current.json"), json);
    rmSync(entryDir, { recursive: true, force: true });
    pruneAotBuilds(repoRoot, UI_AOT_DIR, [`.build-${process.pid}`, `.entry-${process.pid}`]);
    const ms = Date.now() - startedAt;
    log(
      `built ${file} (${(statSync(target).size / 1e6).toFixed(1)} MB, ${bundled} modules, host ${host ? (host.ui ? "+ UI" : "without UI") : "none"}) in ${ms}ms`,
    );
    return { built: true, file, ms };
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
    rmSync(entryDir, { recursive: true, force: true });
    releaseLock();
  }
};

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const verdict = checkRuntimeAot(repoRoot);
    const current = readRuntimeAotBuild(repoRoot);
    const hostFresh = current ? await hostPartFresh(repoRoot, current) : false;
    console.log(
      verdict.usable
        ? `[stella-aot] worker fresh (${current?.file}); host ${hostFresh ? "fresh" : "stale"}`
        : `[stella-aot] not usable: ${verdict.reason}`,
    );
    process.exit(verdict.usable && hostFresh ? 0 : 1);
  }
  try {
    const result = await buildStellaAot({
      force: process.argv.includes("--force"),
      log: (message) => console.log(`[stella-aot] ${message}`),
    });
    if (!result.built) console.log(`[stella-aot] not built: ${result.reason}`);
  } catch (error) {
    console.error("[stella-aot] build failed:", error);
    process.exit(1);
  }
}
