/**
 * WAL checkpoints for databases written on the runtime's JavaScript thread, run on a
 * background thread instead.
 *
 * bun:sqlite is synchronous. SQLite's automatic checkpoint runs inside the COMMIT that pushes
 * the WAL past `wal_autocheckpoint` frames: it copies the frames back into the database file and
 * fsyncs both files. With `synchronous = NORMAL` that is the only fsync a WAL database does, but
 * on a busy disk one fsync can take seconds (btrfs waits for its log or transaction commit, which
 * flushes every other process's writes too). Measured on omarchy with 40 tasks: COMMITs of the
 * chat database held the thread 3–12 s in `btrfs_sync_log`/`wait_log_commit`, and every socket,
 * claim and reply of the runtime waited with it.
 *
 * A database registered here turns its automatic checkpoints off, and one worker thread per
 * process checkpoints it with its own connection: PASSIVE, which never waits for nor blocks a
 * reader or writer, once the WAL holds SQLite's default 1,000 frames or has had frames waiting
 * for a while. The thread reads the frame counts from the WAL index (`-shm`) header, so an idle
 * database costs it no SQLite call. If the thread can't start or dies, the registered
 * connections get their automatic checkpoints back.
 */

import { Worker } from "node:worker_threads";
import path from "node:path";
import { getFileLogger } from "../observability/file-logger.js";
import type { SqliteConnection } from "./shared.js";

/** SQLite's own `wal_autocheckpoint` default, restored when the thread is gone. */
const CHECKPOINT_FRAMES = 1_000;
/** Frames below the threshold are still copied back once writes have paused this long. */
const IDLE_CHECKPOINT_MS = 10_000;
const POLL_MS = 250;
/** A checkpoint that took longer than this is logged: the disk it shows was slow no longer stalls anyone. */
const SLOW_CHECKPOINT_MS = 1_000;

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { Database } = require("bun:sqlite");
const fs = require("node:fs");
const { frames, idleMs, pollMs, slowMs } = workerData;
const watched = new Map();
const header = Buffer.alloc(100);

// The WAL index header (wal.c): two 48-byte copies of WalIndexHdr (isInit at 12, mxFrame at 16),
// then WalCkptInfo, whose nBackfill is at 96. Native byte order; a torn read is skipped.
const walState = (file) => {
  let fd;
  try {
    fd = fs.openSync(file + "-shm", "r");
    if (fs.readSync(fd, header, 0, 100, 0) < 100) return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  if (header[12] !== 1 || header.compare(header, 0, 48, 48, 96) !== 0) return null;
  return { mxFrame: header.readUInt32LE(16), backfilled: header.readUInt32LE(96) };
};

const close = (entry) => {
  try {
    entry.db?.close();
  } catch {}
  entry.db = null;
};

parentPort.on("message", (message) => {
  if (message.type === "watch") {
    if (!watched.has(message.file)) watched.set(message.file, { db: null, mxFrame: -1, changedAt: Date.now() });
  } else if (message.type === "unwatch") {
    const entry = watched.get(message.file);
    watched.delete(message.file);
    if (entry) close(entry);
    parentPort.postMessage({ type: "released", file: message.file });
  }
});

setInterval(() => {
  const now = Date.now();
  for (const [file, entry] of watched) {
    const state = walState(file);
    if (!state) continue;
    if (state.mxFrame !== entry.mxFrame) {
      entry.mxFrame = state.mxFrame;
      entry.changedAt = now;
    }
    const waiting = state.mxFrame - state.backfilled;
    if (waiting <= 0) continue;
    if (waiting < frames && now - entry.changedAt < idleMs) continue;
    const started = performance.now();
    try {
      if (!entry.db) {
        entry.db = new Database(file, { readwrite: true, create: false });
        entry.db.run("PRAGMA busy_timeout = 0");
      }
      entry.db.query("PRAGMA wal_checkpoint(PASSIVE)").get();
    } catch (error) {
      close(entry);
      parentPort.postMessage({ type: "failed", file, error: String(error && error.message || error) });
      continue;
    }
    const ms = performance.now() - started;
    if (ms >= slowMs) parentPort.postMessage({ type: "slow", file, ms: Math.round(ms), frames: waiting });
  }
}, pollMs);
`;

type Registration = { refs: number; restore: Set<() => void> };

const registered = new Map<string, Registration>();
let worker: Worker | null | undefined;

const log = () => getFileLogger();

/** Every registered connection gets SQLite's automatic checkpoints back: the thread is gone. */
const giveBack = (reason: string) => {
  worker = null;
  const restores = [...registered.values()].flatMap((registration) => [
    ...registration.restore,
  ]);
  registered.clear();
  for (const restore of restores) {
    try {
      restore();
    } catch {}
  }
  log()?.warn("storage.wal-checkpoints.stopped", {
    reason,
    databases: restores.length,
  });
};

const ensureWorker = (): Worker | null => {
  if (worker !== undefined) return worker;
  try {
    const started = new Worker(WORKER_SOURCE, {
      eval: true,
      name: "sqlite-wal-checkpoints",
      workerData: {
        frames: CHECKPOINT_FRAMES,
        idleMs: IDLE_CHECKPOINT_MS,
        pollMs: POLL_MS,
        slowMs: SLOW_CHECKPOINT_MS,
      },
    });
    started.unref();
    started.on(
      "message",
      (message: {
        type?: string;
        file?: string;
        ms?: number;
        frames?: number;
        error?: string;
      }) => {
        const database = message.file ? path.basename(message.file) : undefined;
        if (message.type === "slow") {
          log()?.process("storage.wal-checkpoint.slow", {
            database,
            ms: message.ms,
            frames: message.frames,
          });
        } else if (message.type === "failed") {
          log()?.warn("storage.wal-checkpoint.failed", {
            database,
            error: message.error,
          });
        }
      },
    );
    started.on("error", (error) => {
      if (worker === started)
        giveBack(error instanceof Error ? error.message : String(error));
    });
    started.on("exit", (code) => {
      if (worker === started) giveBack(`exited ${code}`);
    });
    worker = started;
  } catch (error) {
    worker = null;
    log()?.warn("storage.wal-checkpoints.unavailable", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return worker;
};

export type WalCheckpoints = {
  /** Whether the background thread checkpoints this database (its connection's automatic checkpoints are off). */
  readonly offThread: boolean;
  /** Before closing the connection: the thread drops its own connection once no other registration needs it. */
  release(): void;
};

const NOT_MOVED: WalCheckpoints = { offThread: false, release: () => {} };

/**
 * Moves the WAL checkpoints of the database at `file` off this thread. `setAutoCheckpoint` runs
 * `PRAGMA wal_autocheckpoint = <frames>` on the caller's connection: 0 now, SQLite's default again
 * if the background thread is ever lost. Only under Bun (bun:sqlite); elsewhere nothing changes.
 */
export const checkpointWalOffThread = (
  file: string,
  setAutoCheckpoint: (frames: number) => void,
): WalCheckpoints => {
  if (!process.versions.bun || !file || file === ":memory:") return NOT_MOVED;
  const thread = ensureWorker();
  if (!thread) return NOT_MOVED;
  const key = path.resolve(file);
  const restore = () => setAutoCheckpoint(CHECKPOINT_FRAMES);
  setAutoCheckpoint(0);
  let registration = registered.get(key);
  if (!registration) {
    registration = { refs: 0, restore: new Set() };
    registered.set(key, registration);
    thread.postMessage({ type: "watch", file: key });
  }
  registration.refs += 1;
  registration.restore.add(restore);
  let released = false;
  return {
    offThread: true,
    release: () => {
      if (released) return;
      released = true;
      const current = registered.get(key);
      if (current !== registration) return;
      current.restore.delete(restore);
      current.refs -= 1;
      if (current.refs > 0) return;
      registered.delete(key);
      worker?.postMessage({ type: "unwatch", file: key });
    },
  };
};

/** Whether the background thread checkpoints the database at `file`. */
export const walCheckpointedOffThread = (file: string): boolean =>
  Boolean(worker) && registered.has(path.resolve(file));

/**
 * `checkpointWalOffThread` for a `SqliteConnection` (stella.sqlite, which the runtime and its
 * host both write on their only thread): released when the connection closes. Checkpoints that
 * can't catch up while tasks keep writing let the WAL grow; `journal_size_limit` truncates it
 * back at the next WAL restart.
 */
export const checkpointConnectionOffThread = (
  db: SqliteConnection,
  file: string,
): void => {
  let closed = false;
  const checkpoints = checkpointWalOffThread(file, (frames) => {
    if (!closed) db.exec(`PRAGMA wal_autocheckpoint = ${frames};`);
  });
  if (checkpoints.offThread)
    db.exec(`PRAGMA journal_size_limit = ${64 * 1024 * 1024};`);
  db.beforeClose(() => {
    closed = true;
    checkpoints.release();
  });
};
