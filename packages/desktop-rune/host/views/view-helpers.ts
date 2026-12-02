// A desktop App's local helper: one script beside the App's file (`<slug>.helper.py`, `.ts`, `.js` or
// `.mjs`, written by the `view` tool's `helper`) that Stella runs on this computer while the App is
// open, for what a view can't do itself (the user's folders, ffmpeg, OBS). It gets a free port on
// 127.0.0.1 (`PORT`), a token the App's requests carry (`STELLA_HELPER_TOKEN`, header
// `X-Stella-Helper-Token`) and a folder of its own (`STELLA_HELPER_DATA`, also its working folder).
//
// Lifetime: it starts when the App opens in a full surface (a tab, not the chat's still card), stops a
// few seconds after the last one closes, restarts when its file changes, and dies with Stella:
// - each helper runs in its own process group, which a stop signals whole (ffmpeg it started included);
// - a small reaper process holds a pipe from this host and kills every group it was told of when the
//   pipe closes, so a host that crashes or is killed leaves nothing behind;
// - every running helper has a record under `<data>/views/helper-pids/`; a host that starts finds the
//   records a dead one left and stops those groups, but only while the process is still the one recorded
//   (same start time), never a reused PID.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import net from "node:net";
import { basename, dirname, extname, join } from "node:path";
import { VIEW_FILE_RE, viewKey } from "@stella/views/paths";

export const HELPER_EXTENSIONS = ["py", "ts", "js", "mjs"] as const;
export const HELPER_TOKEN_HEADER = "x-stella-helper-token";

/** How long a helper may take to listen on its port. */
const START_MS = 20_000;
/** How long a helper outlives the App's last surface (a tab moved or reopened keeps the same one). */
const GRACE_MS = 5_000;
/** How long a stopping helper's group has after SIGTERM before SIGKILL. */
const TERM_MS = 2_000;
const LOG_LINES = 40;
/** Crashes a running helper restarts after, within a minute, before it is left stopped. */
const MAX_RESTARTS = 3;

/** The helper beside a view's file, when it has one. */
export const helperFileFor = (viewFile: string): string | null => {
  if (!VIEW_FILE_RE.test(viewFile)) return null;
  const base = viewFile.replace(VIEW_FILE_RE, "");
  for (const ext of HELPER_EXTENSIONS) {
    const file = `${base}.helper.${ext}`;
    if (existsSync(file)) return file;
  }
  return null;
};

/** What runs a helper file: Python 3 for `.py`, Stella's own Bun for the rest. */
const commandFor = (file: string): { command: string; args: string[]; env: Record<string, string> } => {
  if (extname(file) === ".py") return process.platform === "win32" ? { command: "py", args: ["-3", "-u", file], env: {} } : { command: "python3", args: ["-u", file], env: {} };
  // A compiled (AOT) host is a Bun too, with BUN_BE_BUN.
  return { command: process.execPath, args: ["run", file], env: { BUN_BE_BUN: "1" } };
};

const freePort = (preferred = 0): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", (error) => (preferred ? freePort(0).then(resolve, reject) : reject(error)));
    server.listen({ host: "127.0.0.1", port: preferred, exclusive: true }, () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
  });

const accepts = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

/** When a process started, as the OS says (`ps -o lstart`), to tell it from a later one with the same PID. */
const startTimeOf = (pid: number): string | null => {
  if (process.platform === "win32") return null;
  const out = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 2_000 });
  const text = out.status === 0 ? out.stdout.trim() : "";
  return text || null;
};

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, 0);
    return true;
  } catch {
    return false;
  }
};

const signalGroup = (pid: number, signal: NodeJS.Signals) => {
  if (process.platform === "win32") {
    if (signal === "SIGKILL" || signal === "SIGTERM") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5_000 });
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
};

/** The reaper: kills every group it was told of when this host's pipe closes (or it is told to stop). */
const REAPER = `
const groups = new Set();
const win = process.platform === "win32";
const { spawnSync } = require("node:child_process");
const sig = (pid, s) => { if (win) { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); return; } try { process.kill(-pid, s); } catch {} };
let reaping = false;
const reap = () => {
  if (reaping) return; reaping = true;
  for (const pid of groups) sig(pid, "SIGTERM");
  setTimeout(() => { for (const pid of groups) sig(pid, "SIGKILL"); process.exit(0); }, ${TERM_MS}).unref?.();
  if (groups.size === 0) process.exit(0);
};
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    const pid = Number(line.slice(1));
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (line[0] === "+") groups.add(pid); else if (line[0] === "-") groups.delete(pid);
  }
});
process.stdin.on("end", reap);
process.stdin.on("close", reap);
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, reap);
`;

type Helper = {
  viewFile: string;
  file: string;
  port: number;
  token: string;
  /** Full surfaces of the App holding it. */
  holds: number;
  child: ChildProcess | null;
  state: "idle" | "starting" | "ready" | "failed";
  error: string | null;
  log: string[];
  /** Resolves with the URL once it listens; settled by each start. */
  ready: { promise: Promise<string>; resolve: (url: string) => void; reject: (error: Error) => void };
  stopTimer: ReturnType<typeof setTimeout> | null;
  watcher: FSWatcher | null;
  restarts: number[];
  generation: number;
};

const deferred = () => {
  let resolve!: (url: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // A view that never asks doesn't leave an unhandled rejection behind.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
};

export function createViewHelpers(dataDir: () => string) {
  const helpers = new Map<string, Helper>();
  const pidDir = () => join(dataDir(), "views", "helper-pids");
  let reaper: ChildProcess | null = null;

  const tellReaper = (line: string) => {
    if (!reaper) {
      reaper = spawn(process.execPath, ["-e", REAPER], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, BUN_BE_BUN: "1" }, windowsHide: true });
      reaper.unref();
      reaper.on("exit", () => {
        reaper = null;
      });
      // Its pipe is not what keeps this host alive.
      (reaper.stdin as unknown as { unref?: () => void } | null)?.unref?.();
    }
    reaper.stdin?.write(`${line}\n`);
  };

  /** Stops what a host before this one left running, by its records (only processes that are still the recorded ones). */
  const sweep = () => {
    let names: string[] = [];
    try {
      names = readdirSync(pidDir());
    } catch {
      return;
    }
    for (const name of names) {
      const file = join(pidDir(), name);
      try {
        const record = JSON.parse(readFileSync(file, "utf8")) as { pid?: number; started?: string | null; host?: number };
        const pid = Number(record.pid);
        const alive = Number.isInteger(pid) && pid > 0 && record.host !== process.pid && groupAlive(pid);
        if (alive && record.started && startTimeOf(pid) === record.started) {
          console.error(`[views] stopping a helper an earlier Stella left running (pid ${pid})`);
          signalGroup(pid, "SIGTERM");
          setTimeout(() => signalGroup(pid, "SIGKILL"), TERM_MS).unref?.();
        }
      } catch {
        // A half-written record.
      }
      rmSync(file, { force: true });
    }
  };
  sweep();

  const record = (pid: number, helper: Helper) => {
    try {
      mkdirSync(pidDir(), { recursive: true });
      writeFileSync(join(pidDir(), `${pid}.json`), JSON.stringify({ pid, started: startTimeOf(pid), host: process.pid, file: helper.file }));
    } catch (error) {
      console.error("[views] couldn't record a helper:", error);
    }
  };
  const unrecord = (pid: number) => rmSync(join(pidDir(), `${pid}.json`), { force: true });

  const note = (helper: Helper, text: string) => {
    for (const line of text.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      helper.log.push(line.length > 400 ? `${line.slice(0, 400)}…` : line);
      if (helper.log.length > LOG_LINES) helper.log.shift();
      if (process.env.STELLA_VIEWS_LOG === "1") console.error(`[helper ${basename(helper.file)}] ${line}`);
    }
  };

  const failure = (helper: Helper, why: string) => {
    const tail = helper.log.slice(-12).join("\n");
    return `${basename(helper.file)} ${why}${tail ? `:\n${tail}` : ""}`;
  };

  /** Stops the helper's process group (its own children too); resolves once the helper has exited. */
  const kill = (helper: Helper): Promise<void> => {
    const child = helper.child;
    helper.child = null;
    if (!child?.pid) return Promise.resolve();
    const pid = child.pid;
    const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>((resolve) => child.once("exit", () => resolve()));
    signalGroup(pid, "SIGTERM");
    const timer = setTimeout(() => {
      if (groupAlive(pid)) signalGroup(pid, "SIGKILL");
      tellReaper(`-${pid}`);
      unrecord(pid);
    }, TERM_MS);
    timer.unref?.();
    return exited;
  };

  const start = async (helper: Helper) => {
    if (helper.child) return;
    const generation = ++helper.generation;
    helper.state = "starting";
    helper.error = null;
    helper.port = await freePort(helper.port);
    if (generation !== helper.generation || helper.holds === 0) return;
    const data = join(dataDir(), "views", "helper-data", viewKey(helper.viewFile));
    mkdirSync(data, { recursive: true });
    const { command, args, env } = commandFor(helper.file);
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd: data,
        env: {
          ...process.env,
          ...env,
          PORT: String(helper.port),
          STELLA_HELPER_PORT: String(helper.port),
          STELLA_HELPER_TOKEN: helper.token,
          STELLA_HELPER_DATA: data,
          PYTHONUNBUFFERED: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
    } catch (error) {
      helper.state = "failed";
      helper.error = `${basename(helper.file)} couldn't start: ${error instanceof Error ? error.message : String(error)}`;
      helper.ready.reject(new Error(helper.error));
      return;
    }
    helper.child = child;
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => note(helper, d));
    child.stderr?.on("data", (d: string) => note(helper, d));
    const pid = child.pid;
    if (pid) {
      tellReaper(`+${pid}`);
      record(pid, helper);
    }
    child.once("error", (error) => {
      note(helper, String(error.message));
    });
    child.once("exit", (code, signal) => {
      if (pid) {
        // Its group may outlive it (a child it started): the stop path reaps it.
        if (!groupAlive(pid)) {
          tellReaper(`-${pid}`);
          unrecord(pid);
        } else if (helper.child !== child) {
          // Stopped by us: kill() finishes it.
        } else {
          signalGroup(pid, "SIGKILL");
          tellReaper(`-${pid}`);
          unrecord(pid);
        }
      }
      if (helper.child !== child) return;
      helper.child = null;
      const why = signal ? `stopped (${signal})` : `exited with code ${code}`;
      if (helper.state === "starting") {
        helper.state = "failed";
        helper.error = failure(helper, `${why} before it listened on port ${helper.port}`);
        helper.ready.reject(new Error(helper.error));
        return;
      }
      // It crashed while the App was open: start it again, a few times a minute at most.
      const now = Date.now();
      helper.restarts = helper.restarts.filter((t) => now - t < 60_000);
      if (helper.holds > 0 && helper.restarts.length < MAX_RESTARTS) {
        helper.restarts.push(now);
        note(helper, `[stella] the helper ${why}; starting it again`);
        helper.ready = deferred();
        setTimeout(() => void start(helper), 500).unref?.();
        return;
      }
      helper.state = "failed";
      helper.error = failure(helper, why);
      helper.ready = deferred();
      helper.ready.reject(new Error(helper.error));
    });
    // Ready once it accepts a connection on its port.
    const until = Date.now() + START_MS;
    while (helper.child === child && helper.state === "starting") {
      if (await accepts(helper.port)) {
        if (helper.child !== child) return;
        helper.state = "ready";
        helper.ready.resolve(`http://127.0.0.1:${helper.port}`);
        return;
      }
      if (Date.now() > until) {
        helper.state = "failed";
        helper.error = failure(helper, `didn't listen on port ${helper.port} (its PORT) within ${START_MS / 1000} s`);
        helper.ready.reject(new Error(helper.error));
        void kill(helper);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  const stop = (helper: Helper): Promise<void> => {
    helper.generation += 1;
    const exited = kill(helper);
    if (helper.state === "starting") helper.ready.reject(new Error(`${basename(helper.file)} stopped: the App closed`));
    helper.state = "idle";
    helper.ready = deferred();
    return exited;
  };

  /** Starts it again with the new file (an agent's edit), keeping its port. */
  const restart = async (helper: Helper) => {
    const generation = helper.generation + 1;
    // The old one lets go of its port first, so the App's URL stays the same.
    await stop(helper);
    if (helper.generation !== generation) return;
    helper.restarts = [];
    const file = helperFileFor(helper.viewFile);
    if (!file) return;
    helper.file = file;
    if (helper.holds > 0) void start(helper);
  };

  const watchFiles = (helper: Helper) => {
    if (helper.watcher) return;
    const dir = dirname(helper.viewFile);
    const stem = basename(helper.viewFile).replace(VIEW_FILE_RE, "");
    const names = new Set(HELPER_EXTENSIONS.map((ext) => `${stem}.helper.${ext}`));
    let pending: ReturnType<typeof setTimeout> | null = null;
    try {
      helper.watcher = watch(dir, (_event, name) => {
        if (!name || !names.has(String(name))) return;
        if (pending) clearTimeout(pending);
        pending = setTimeout(() => {
          pending = null;
          void restart(helper);
        }, 150);
      });
    } catch (error) {
      console.error(`[views] can't watch ${dir}:`, error);
    }
  };

  const helperFor = (viewFile: string): Helper | null => {
    const existing = helpers.get(viewFile);
    if (existing) return existing;
    const file = helperFileFor(viewFile);
    if (!file) return null;
    const helper: Helper = {
      viewFile,
      file,
      port: 0,
      token: crypto.randomUUID().replace(/-/gu, ""),
      holds: 0,
      child: null,
      state: "idle",
      error: null,
      log: [],
      ready: deferred(),
      stopTimer: null,
      watcher: null,
      restarts: [],
      generation: 0,
    };
    helpers.set(viewFile, helper);
    watchFiles(helper);
    return helper;
  };

  const stopAll = () => {
    for (const helper of helpers.values()) {
      helper.watcher?.close();
      const pid = helper.child?.pid;
      helper.child = null;
      if (pid) {
        signalGroup(pid, "SIGTERM");
        unrecord(pid);
      }
    }
    // The reaper sends SIGKILL to what is left once this host is gone.
    reaper?.stdin?.end();
  };
  process.once("exit", stopAll);

  return {
    /** Whether the view's file has a helper beside it (it is a local desktop App). */
    has: (viewFile: string): boolean => helpers.has(viewFile) || helperFileFor(viewFile) !== null,
    /** A full surface of the App opened: its helper starts (or keeps running). Returns the release. */
    hold(viewFile: string): () => void {
      const helper = helperFor(viewFile);
      if (!helper) return () => undefined;
      helper.holds += 1;
      if (helper.stopTimer) clearTimeout(helper.stopTimer);
      helper.stopTimer = null;
      if (!helper.child && helper.state !== "starting") {
        // Opening the App again after a failure is another try.
        if (helper.state === "failed") {
          helper.restarts = [];
          helper.ready = deferred();
        }
        void start(helper);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        helper.holds -= 1;
        if (helper.holds > 0) return;
        helper.stopTimer = setTimeout(() => {
          helper.stopTimer = null;
          if (helper.holds === 0) void stop(helper);
        }, GRACE_MS);
        helper.stopTimer.unref?.();
      };
    },
    /** The helper's base URL once it listens (it starts when the App opens); rejects with why it couldn't. */
    url(viewFile: string): Promise<string> {
      const helper = helperFor(viewFile);
      if (!helper) return Promise.reject(new Error("This App has no helper: give the view tool a helper"));
      if (helper.state === "failed" && helper.holds > 0) {
        // Asked again after a failure: one more try.
        helper.restarts = [];
        helper.ready = deferred();
        void start(helper);
      }
      return helper.ready.promise;
    },
    /** The helper's port and token, for the App's own fetches to it. */
    endpoint(viewFile: string): { port: number; token: string } | null {
      const helper = helpers.get(viewFile);
      return helper && helper.port ? { port: helper.port, token: helper.token } : null;
    },
    status(viewFile: string): { state: string; error: string | null; pid: number | null; port: number; log: string[] } | null {
      const helper = helpers.get(viewFile);
      return helper ? { state: helper.state, error: helper.error, pid: helper.child?.pid ?? null, port: helper.port, log: helper.log.slice() } : null;
    },
    stopAll,
  };
}

export type ViewHelpers = ReturnType<typeof createViewHelpers>;
