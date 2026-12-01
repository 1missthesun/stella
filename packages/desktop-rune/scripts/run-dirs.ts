// Where Rune test-copy runs (session.ts, perf.ts) keep their folders, and the sweep that stops dead ones piling up.
//
// A run folder holds the copy's whole Stella data dir (hundreds of MB once an agent has run), so it must sit on
// disk: on Linux /tmp is usually tmpfs, i.e. RAM and swap, and dozens of stopped runs there once filled enough
// memory for systemd-oomd to kill the user's own Stella. Linux uses /var/tmp (on disk, and like /tmp it gives
// short paths: the runtime, bridge and Wayland sockets live under the run folder and Unix socket paths stop at
// 108 bytes, which a run under ~/.cache would overshoot). macOS's /tmp and Windows' temp folder are on disk.

import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const LINUX = process.platform === "linux";
const WIN = process.platform === "win32";

/** A stopped run nobody restarted within this long is gone; one stopped with --keep-data lasts a day. */
const DEAD_RUN_MS = 2 * 60 * 60 * 1000;
const KEPT_RUN_MS = 24 * 60 * 60 * 1000;

export const runsRoot = () => {
  const configured = process.env.STELLA_RUNE_RUNS_DIR?.trim();
  if (configured) return configured;
  if (WIN) return os.tmpdir();
  if (LINUX && existsSync("/var/tmp")) return "/var/tmp";
  return "/tmp";
};

export const runDirFor = (name: string) => path.join(runsRoot(), `sr-${name}`);

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

const readRecord = (file: string): { pids?: Record<string, number>; keptData?: boolean } | null => {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
};

const mtime = (file: string) => { try { return statSync(file).mtimeMs; } catch { return 0; } };

/**
 * Delete run folders whose processes are all gone and that nobody touched for a while: runs an agent never
 * stopped (it died, or its Stella did), and stopped runs kept with --keep-data that were never restarted.
 * Only this user's `sr-*` folders, never `keep` (the run being started), never one with a live recorded process.
 * Also sweeps the old location (/tmp on Linux), where runs lived before they moved to disk.
 */
export function sweepDeadRuns(keep: string): string[] {
  const roots = [...new Set([runsRoot(), ...(LINUX ? ["/tmp"] : [])])];
  const uid = process.getuid?.();
  const now = Date.now();
  const swept: string[] = [];
  for (const root of roots) {
    let entries: string[];
    try { entries = readdirSync(root).filter((name) => /^sr-[a-z0-9-]{1,22}$/i.test(name)); } catch { continue; }
    for (const name of entries) {
      const dir = path.join(root, name);
      if (path.resolve(dir) === path.resolve(keep)) continue;
      let info;
      try { info = statSync(dir); } catch { continue; }
      if (!info.isDirectory() || (uid !== undefined && info.uid !== uid)) continue;
      const pointer = readRecord(path.join(dir, "run.json"));
      const last = readRecord(path.join(dir, "last-run.json"));
      if (Object.values({ ...last?.pids, ...pointer?.pids }).some((pid) => typeof pid === "number" && pid > 0 && alive(pid))) continue;
      const touched = Math.max(info.mtimeMs, ...["run.json", "last-run.json", "host.log", "metrics.jsonl", "desktop.log"].map((f) => mtime(path.join(dir, f))));
      if (now - touched < (last?.keptData ? KEPT_RUN_MS : DEAD_RUN_MS)) continue;
      try { rmSync(dir, { recursive: true, force: true }); swept.push(dir); } catch {}
    }
  }
  return swept;
}
