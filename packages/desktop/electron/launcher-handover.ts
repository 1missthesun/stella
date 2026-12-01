// Moving Stella onto a newer launcher that is staged on disk, for launchers too old to do it themselves.
//
// The native launchers stage their own updates (Linux bin/stella-launcher, the macOS Stella.app bundle,
// Windows Stella.exe in the install folder) and stay resident for as long as Stella runs. Until launcher
// 132 a launcher moved onto a staged one only when that same process had staged it and Stella asked
// for a relaunch (exit 75); a launcher that was itself started by a handover (`--start`), or that
// restarted Stella after a crash, respawned Stella inside itself, so an install left open for weeks
// could stay on an old launcher (and on Electron when the source pins the Rune engine) indefinitely.
//
// Newer launchers check the disk before every start and say so with STELLA_LAUNCHER_HANDOVER=1. For
// the others, Stella does it: it starts the staged launcher detached, waiting until the resident one
// has exited, and exits 0, which every launcher treats as "Stella quit" (no window, no failure screen,
// no respawn). The single-instance lock is never contended: the new launcher starts only once the old
// one has released it.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type StagedLauncher = {
  /** The resident launcher's version (STELLA_LAUNCHER_VERSION). */
  from: number;
  /** The staged launcher's version. */
  to: number;
  /** Linux and Windows: the launcher binary; macOS: the Stella.app bundle. */
  target: string;
  /** The resident launcher's pid when known (Windows: Stella's parent, which exits just before it). */
  waitFor: number | null;
  root: string;
  env: NodeJS.ProcessEnv;
  /** The staged launcher may start another engine than this one (Electron here, Rune pinned). */
  mayChangeEngine: boolean;
};

const RECORD = "launcher-handover.json";
const HOLD_FILE = "launcher-handover-hold.json";
// A handover from the same version to the same version is not tried again for this long unless Stella
// has run under the new launcher since (it cleared the record): the old launcher didn't exit, or the
// new one didn't start.
const RETRY_AFTER_MS = 10 * 60_000;
const PROBE_TIMEOUT_MS = 10_000;

type Record = {
  probe?: { target: string; size: number; mtimeMs: number; version: number };
  attempt?: { from: number; to: number; at: number };
};

const log = (message: string) => console.log(`[launcher-handover] ${message}`);

const readRecord = (root: string): Record => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, RECORD), "utf8")) as Record;
  } catch {
    return {};
  }
};

const writeRecord = (root: string, record: Record) => {
  try {
    const file = path.join(root, RECORD);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(record));
    fs.renameSync(`${file}.tmp`, file);
  } catch {}
};

const positiveInt = (text: string | undefined | null) => {
  const value = Number.parseInt(String(text ?? "").trim(), 10);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

/** Runs `<binary> --version`; a probe of an unchanged file is remembered in the record. */
const probeVersion = (root: string, record: Record, target: string): number | null => {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const known = record.probe;
  if (known && known.target === target && known.size === stat.size && known.mtimeMs === stat.mtimeMs) {
    return known.version > 0 ? known.version : null;
  }
  const result = spawnSync(target, ["--version"], {
    encoding: "utf8",
    timeout: PROBE_TIMEOUT_MS,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const version = result.status === 0 ? positiveInt(result.stdout) : null;
  record.probe = { target, size: stat.size, mtimeMs: stat.mtimeMs, version: version ?? 0 };
  writeRecord(root, record);
  return version;
};

// --- Linux ---

const procStat = (pid: number) => {
  try {
    const text = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0], ppid: Number(fields[1]) };
  } catch {
    return null;
  }
};

/** The launcher is Stella's parent (Electron) or grandparent (the Rune host, under stella-engine). */
const linuxLauncherPid = () => {
  let pid = process.ppid;
  for (let hop = 0; hop < 4 && pid > 1; hop++) {
    try {
      if (path.basename(fs.readlinkSync(`/proc/${pid}/exe`)).startsWith("stella-launcher")) return pid;
    } catch {}
    pid = procStat(pid)?.ppid ?? 0;
  }
  return null;
};

/** The launcher's own starting environment: what its own exec handover would pass on. */
const linuxEnvironment = (pid: number): NodeJS.ProcessEnv | null => {
  try {
    const env: NodeJS.ProcessEnv = {};
    for (const entry of fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")) {
      const eq = entry.indexOf("=");
      if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
    return Object.keys(env).length > 0 ? env : null;
  } catch {
    return null;
  }
};

// --- macOS ---

const psLine = (pid: number, columns: string) => {
  const result = spawnSync("/bin/ps", ["-ww", "-o", columns, "-p", String(pid)], {
    encoding: "utf8",
    timeout: 5_000,
  });
  return result.status === 0 ? result.stdout.trim() : "";
};

const macLauncher = () => {
  let pid = process.ppid;
  for (let hop = 0; hop < 4 && pid > 1; hop++) {
    const line = psLine(pid, "ppid=,comm=");
    const match = /^(\d+)\s+(.+)$/.exec(line);
    if (!match) return null;
    const command = match[2];
    const at = command.indexOf(".app/Contents/MacOS/StellaLauncher");
    if (at > 0) return { pid, bundle: command.slice(0, at + 4) };
    pid = Number(match[1]);
  }
  return null;
};

const bundleVersion = (bundle: string) => {
  const plist = path.join(bundle, "Contents", "Info.plist");
  try {
    const text = fs.readFileSync(plist, "utf8");
    const match = /<key>CFBundleVersion<\/key>\s*<string>\s*(\d+)\s*<\/string>/.exec(text);
    if (match) return positiveInt(match[1]);
  } catch {}
  const result = spawnSync("/usr/bin/plutil", ["-extract", "CFBundleVersion", "raw", "-o", "-", plist], {
    encoding: "utf8",
    timeout: 5_000,
  });
  return result.status === 0 ? positiveInt(result.stdout) : null;
};

// --- Windows ---

const windowsInstallDir = () => {
  const configured = process.env.STELLA_LAUNCHER_INSTALL_DIR?.trim();
  if (configured) return configured.replace(/[\\/]+$/, "");
  const local = process.env.LOCALAPPDATA?.trim();
  return local ? path.join(local, "Programs", "Stella") : null;
};

// What a launcher sets for Stella (and Stella for itself), which the next launcher sets again.
const CHILD_ONLY = [
  /^STELLA_LAUNCHER(_DATA_DIR|_VERSION|_PUBLISHED|_HANDOVER|_PIPE|_PUBKEY|_SERVER_ID|_SERVER_NAME|_USER_DATA_DIR|_RTKIT|_RTTIME|_ENGINE|_UPSTREAM_BRANCH)?$/,
  /^STELLA_RUNE_/,
  /^ELECTRON_/,
  /^STELLA_(BUN_PATH|GIT_BIN|APP_HYDRATION|TELEMETRY_ENVIRONMENT|RUNTIME_STATE_DIR|V2_DEV_DATA_DIR)$/,
  /^(NODE_OPTIONS|GIT_CEILING_DIRECTORIES|CHROME_DESKTOP|VITE_STELLA_BACKEND_URL)$/,
];

// What the macOS launcher's own handover passes to the next one (`handoverEnvironment` in
// launcher/macos/Sources/StellaLauncher/Updater.swift; scripts/invariants/native-launcher-handover-env.mjs
// keeps the two the same): its settings and what it hands Stella on purpose, no other STELLA_* variable.
const MAC_HANDOVER_ENVIRONMENT = new Set([
  "STELLA_LAUNCHER_ROOT", "STELLA_LAUNCHER_KEY_FILE", "STELLA_LAUNCHER_BACKEND_URL",
  "STELLA_LAUNCHER_ENGINE", "STELLA_LAUNCHER_ENGINE_BIN", "STELLA_LAUNCHER_BUNDLE_MANIFEST",
  "STELLA_LAUNCHER_MIRROR_URL", "STELLA_LAUNCHER_UPDATE_URL", "STELLA_LAUNCHER_UPDATE_REQUIREMENT",
  "STELLA_LAUNCHER_UPDATE_INTERVAL_SECONDS", "STELLA_LAUNCHER_UPDATE_DELAY_SECONDS",
  "STELLA_LAUNCHER_READY_TIMEOUT_SECONDS", "STELLA_LAUNCHER_STABLE_SECONDS",
  "STELLA_LAUNCHER_PREPARE_TIMEOUT_SECONDS", "STELLA_LAUNCHER_IDENTITY_RETRY_SECONDS",
  "STELLA_LAUNCHER_REPAIR_SECONDS", "STELLA_LAUNCHER_ELECTRON_IDENTITY_URL",
  "STELLA_LAUNCHER_UNSIGNED_ELECTRON", "STELLA_RELEASES_URL", "STELLA_DATA_DIR", "STELLA_DEV_HARNESS",
  "STELLA_DEV_HARNESS_STORAGE_KEY", "STELLA_DEV_HARNESS_STORAGE_KEY_FILE",
  "STELLA_DEV_HARNESS_SESSION_TOKEN", "STELLA_V2_DEV_USER_DATA_DIR", "STELLA_REMOTE_DEBUG_PORT",
  "STELLA_BROWSER_BRIDGE", "STELLA_BROWSER_SOCKET_DIR", "STELLA_BROWSER_EXT_PORT",
]);

const cleanedEnvironment = () => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !CHILD_ONLY.some((pattern) => pattern.test(key))) env[key] = value;
  }
  return env;
};

/** The source pins a stella-engine build for this platform and Stella runs on Electron now. */
const mayChangeEngine = (root: string, app: string | null) => {
  if (process.env.STELLA_LAUNCHER_ENGINE === "rune" || !app) return false;
  if (fs.existsSync(path.join(root, "electron-engine"))) return false;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(app, "packages", "desktop", "launcher.json"), "utf8")) as {
      stellaEngine?: { version?: string; assets?: { [platform: string]: unknown } };
    };
    const platform = `${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
    return Boolean(manifest.stellaEngine?.version && manifest.stellaEngine.assets?.[platform]);
  } catch {
    return false;
  }
};

/**
 * The launcher to move onto, or null: Stella runs under a published launcher that doesn't hand over
 * by itself, and a newer one is staged where that launcher's updater puts it.
 */
export const findStagedLauncher = (appDir: string | null): StagedLauncher | null => {
  if (process.env.STELLA_LAUNCHER !== "1") return null;
  const from = positiveInt(process.env.STELLA_LAUNCHER_VERSION);
  const root = process.env.STELLA_LAUNCHER_DATA_DIR?.trim();
  if (!from || !root) return null;
  const record = readRecord(root);
  // Stella runs under the launcher an earlier handover started (or a newer one): it worked, so the
  // next handover from an older launcher isn't held back.
  if (record.attempt && from >= record.attempt.to) {
    delete record.attempt;
    writeRecord(root, record);
  }
  if (process.env.STELLA_LAUNCHER_HANDOVER === "1") return null;
  // A test root (the launcher gives Stella its own user data there) is named again for the next launcher.
  const testRoot = Boolean(process.env.STELLA_LAUNCHER_USER_DATA_DIR?.trim());
  // The macOS and Windows launchers don't pass a test root's key file on to Stella (and the system
  // keeps other processes' environments to themselves there): without it the next launcher would
  // sign the test install with the user's real key, so the handover is left to the launcher.
  if (testRoot && process.platform !== "linux" && !process.env.STELLA_LAUNCHER_KEY_FILE?.trim()) {
    log("a test root's key file isn't known here; leaving any handover to the launcher");
    return null;
  }
  try {
    let plan: StagedLauncher | null = null;
    if (process.platform === "linux") {
      const target = path.join(root, "bin", "stella-launcher");
      const pid = linuxLauncherPid();
      if (pid) {
        const running = fs.statSync(`/proc/${pid}/exe`);
        const staged = fs.statSync(target, { throwIfNoEntry: false });
        if (!staged || (staged.ino === running.ino && staged.dev === running.dev)) return null;
      }
      const to = probeVersion(root, record, target);
      if (!to || to <= from) return null;
      const env = (pid ? linuxEnvironment(pid) : null) ?? cleanedEnvironment();
      if (testRoot) env.STELLA_LAUNCHER_ROOT ??= root;
      plan = { from, to, target, waitFor: pid, root, env, mayChangeEngine: mayChangeEngine(root, appDir) };
    } else if (process.platform === "darwin") {
      const launcher = macLauncher();
      if (!launcher) return null;
      const to = bundleVersion(launcher.bundle);
      if (!to || to <= from) return null;
      // As the launcher's own handover: its settings and what it hands Stella on purpose, less what
      // the resident launcher set for this Stella (STELLA_LAUNCHER_ENGINE=rune among them).
      const env: NodeJS.ProcessEnv = {};
      for (const [key, value] of Object.entries(cleanedEnvironment())) {
        if (MAC_HANDOVER_ENVIRONMENT.has(key) && value !== undefined) env[key] = value;
      }
      if (testRoot) env.STELLA_LAUNCHER_ROOT = root;
      plan = { from, to, target: launcher.bundle, waitFor: launcher.pid, root, env, mayChangeEngine: mayChangeEngine(root, appDir) };
    } else if (process.platform === "win32") {
      const dir = windowsInstallDir();
      if (!dir) return null;
      const target = path.join(dir, "Stella.exe");
      const to = probeVersion(root, record, target);
      if (!to || to <= from) return null;
      const env = cleanedEnvironment();
      if (testRoot) env.STELLA_LAUNCHER_ROOT = root;
      plan = { from, to, target, waitFor: process.ppid > 0 ? process.ppid : null, root, env, mayChangeEngine: mayChangeEngine(root, appDir) };
    }
    if (!plan) return null;
    const attempt = record.attempt;
    if (attempt && attempt.from === from && attempt.to === plan.to && Date.now() - attempt.at < RETRY_AFTER_MS) {
      log(`launcher ${plan.to} was already started for ${from} at ${new Date(attempt.at).toISOString()}; not again yet`);
      return null;
    }
    return plan;
  } catch (error) {
    log(`could not look for a staged launcher: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
};

// Waits (60 s at most) until the resident launcher has exited and released the lock, then becomes
// the new launcher. Descriptors Stella inherited (the launcher channel on 3, Rune's bridge on 4 and 5)
// are closed first so nothing keeps the old channel open.
const POSIX_HELPER = `
exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-
pid="$1"; lock="$2"; shift 2
i=0
while [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; do
  if [ -r "/proc/$pid/stat" ]; then
    case "$(sed 's/.*) //' "/proc/$pid/stat" 2>/dev/null)" in Z*) break ;; esac
  else
    case "$(ps -o stat= -p "$pid" 2>/dev/null)" in *Z*) break ;; esac
  fi
  i=$((i + 1))
  [ "$i" -ge 600 ] && exit 1
  sleep 0.1
done
if [ -n "$lock" ] && command -v flock >/dev/null 2>&1; then
  flock -w 30 "$lock" true || exit 1
fi
exec "$@"
`;

/**
 * Starts the staged launcher so that it takes over once this Stella and the resident launcher have
 * exited. Stella must then exit 0 (launcherExitCode). `hold` is the macOS update hold, shown by the
 * new launcher until the new Stella is ready.
 */
export const startStagedLauncher = (plan: StagedLauncher, options: { hold?: object | null } = {}): boolean => {
  try {
    if (process.platform === "win32") {
      const args = ["--start"];
      if (plan.waitFor) args.push("--after", String(plan.waitFor));
      const child = spawn(plan.target, args, {
        cwd: path.dirname(plan.target),
        env: plan.env,
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      child.unref();
    } else {
      let command: string[];
      let env = plan.env;
      if (process.platform === "darwin") {
        const launcherArgs = ["--start"];
        if (options.hold) {
          const file = path.join(plan.root, HOLD_FILE);
          fs.writeFileSync(file, JSON.stringify(options.hold));
          launcherArgs.push("--hold-window", file);
        }
        const envArgs = Object.entries(plan.env).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
        command = ["/usr/bin/open", "-n", "-g", ...envArgs, plan.target, "--args", ...launcherArgs];
        env = cleanedEnvironment();
      } else {
        command = [plan.target, "--start"];
      }
      const child = spawn(
        "/bin/sh",
        ["-c", POSIX_HELPER, "stella-launcher-handover", String(plan.waitFor ?? ""), path.join(plan.root, "launcher.lock"), ...command],
        { env, detached: true, stdio: "ignore" },
      );
      child.unref();
    }
  } catch (error) {
    log(`could not start launcher ${plan.to}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
  const record = readRecord(plan.root);
  record.attempt = { from: plan.from, to: plan.to, at: Date.now() };
  writeRecord(plan.root, record);
  log(`launcher ${plan.to} takes over from ${plan.from} once it has exited (${plan.target})`);
  return true;
};
