// The Phonon-2.5 speech model that local dictation runs (engine/phonon, Linux and Windows).
//
// One immutable file, named by its SHA-256 on dl.stella.sh (scripts/publish-dictation-model.mjs puts
// it there). It downloads in the background a while after launch, so the first window and first-run
// setup never wait on it, and at once when someone dictates before it's here. The download resumes
// from what an earlier one left (an HTTP Range request onto `<file>.partial`), is checked against its
// size and SHA-256, and becomes the model only by a rename, so a half-written model never loads.

import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, promises as fs, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getFileLogger } from "@stella/node-shared/observability/file-logger";

export const PHONON_MODEL = {
  name: "phonon-2.5",
  bytes: 155_821_949,
  sha256: "c7d89b708051ca9a6cf0c82b4d7a96843570b32871b0e7f8e1952660fb275c3c",
} as const;

/** Where the published model lives: `<releases>/models/dictation/<name>/<sha256>/<name>.sphn`. */
export const phononModelUrl = (): string => {
  const explicit = process.env.STELLA_DICTATION_MODEL_URL?.trim();
  if (explicit) return explicit;
  const base = (process.env.STELLA_RELEASES_URL?.trim() || "https://dl.stella.sh").replace(/\/+$/, "");
  return `${base}/models/dictation/${PHONON_MODEL.name}/${PHONON_MODEL.sha256}/${PHONON_MODEL.name}.sphn`;
};

/** The launchers' install root (STELLA_LAUNCHER_DATA_DIR, as chrome-runtime.ts reads it), else where it would be: local, never roaming. */
const installRoot = (): string => {
  const launcher = process.env.STELLA_LAUNCHER_DATA_DIR?.trim() || process.env.STELLA_LAUNCHER_ROOT?.trim();
  if (launcher) return path.resolve(launcher.replace(/^~(?=$|[\\/])/, os.homedir()));
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Stella");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Stella");
  const xdg = process.env.XDG_DATA_HOME?.trim();
  return path.join(xdg || path.join(os.homedir(), ".local", "share"), "stella");
};

export const modelDir = (): string => path.join(installRoot(), "models", "dictation");
const fileName = `${PHONON_MODEL.name}-${PHONON_MODEL.sha256.slice(0, 12)}.sphn`;
export const modelPath = (): string => path.join(modelDir(), fileName);

/** How long after launch the background download starts: setup and the first window come first. */
const BACKGROUND_DELAY_MS = 45_000;
const RETRY_MIN_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;
/** Nothing arrived for this long: the connection is dead even if the socket isn't. */
const STALL_MS = 60_000;
/** Another Stella on this computer holds the download; look again after this. */
const LOCK_RETRY_MS = 15_000;
/** Someone is waiting on the model (a dictation): retry this soon, and give up on their behalf after this many failures in a row. */
const WAITED_RETRY_MS = 5_000;
const WAITER_FAILURES = 3;

/** Download locks this process holds now, by token: shared by every host generation in it (a host swap
 * reloads this module), so a lock with this process's pid is stale only when no generation holds it. */
const heldLocks: Set<string> = ((globalThis as Record<symbol, unknown>)[Symbol.for("stella.localDictation.heldLocks")] ??= new Set<string>()) as Set<string>;

/** The installed model, if it is there whole (a short file never counts). */
const installed = (): string | null => {
  try {
    return statSync(modelPath()).size === PHONON_MODEL.bytes ? modelPath() : null;
  } catch {
    return null;
  }
};

export type ModelState =
  | { phase: "ready"; path: string }
  | { phase: "missing" }
  | { phase: "downloading"; receivedBytes: number; totalBytes: number }
  | { phase: "failed"; receivedBytes: number; totalBytes: number; error: string };

class ModelDownloadError extends Error {}

const note = (event: string, fields: Record<string, unknown>, warn = false): void => {
  const logger = getFileLogger();
  if (warn) logger?.warn(`local-dictation.${event}`, fields);
  else logger?.process(`local-dictation.${event}`, fields);
  console.error(`[local-dictation] ${event}`, JSON.stringify(fields));
};

const pidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const hashFile = (file: string, hash: ReturnType<typeof createHash>): Promise<void> =>
  new Promise((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve());
  });

/** Windows: an antivirus scanning the file it just saw written holds it for a moment, and the rename fails until it lets go. */
const renameWithRetry = async (from: string, to: string): Promise<void> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
};

export class PhononModel {
  private state: ModelState;
  private running: Promise<string> | null = null;
  private waiters: Array<{ resolve: (file: string) => void; reject: (error: Error) => void; failures: number }> = [];
  private abort: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private backgroundTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private disposed = false;
  private readonly listeners = new Set<(state: ModelState) => void>();

  constructor() {
    const file = installed();
    this.state = file ? { phase: "ready", path: file } : { phase: "missing" };
  }

  current(): ModelState {
    if (this.state.phase === "ready" && !existsSync(this.state.path)) this.state = { phase: "missing" };
    return this.state;
  }

  onChange(listener: (state: ModelState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts the download a while after launch, unless the model is already here. */
  scheduleBackground(): void {
    if (this.current().phase === "ready" || this.backgroundTimer || this.disposed) return;
    this.backgroundTimer = setTimeout(() => {
      this.backgroundTimer = null;
      if (this.current().phase !== "ready") void this.ensure().catch(() => undefined);
    }, BACKGROUND_DELAY_MS);
    this.backgroundTimer.unref?.();
  }

  /** The model's path, downloading it now (ahead of any waiting retry) if it isn't here yet. */
  ensure(): Promise<string> {
    const state = this.current();
    if (state.phase === "ready") return Promise.resolve(state.path);
    if (this.disposed) return Promise.reject(new Error("Stella is closing."));
    if (this.backgroundTimer) {
      clearTimeout(this.backgroundTimer);
      this.backgroundTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const waiting = new Promise<string>((resolve, reject) => this.waiters.push({ resolve, reject, failures: 0 }));
    if (!this.running) this.run();
    return waiting;
  }

  /** Stops any download and waits until it has let go of the partial file and its lock (a host swap
   * starts the next generation's downloader only after this). */
  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.backgroundTimer) clearTimeout(this.backgroundTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.backgroundTimer = null;
    this.retryTimer = null;
    this.abort?.abort(new ModelDownloadError("Stella is closing."));
    this.settleWaiters(new Error("Stella is closing."));
    await this.running?.catch(() => undefined);
  }

  private set(state: ModelState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  private settleWaiters(result: string | Error): void {
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) {
      if (typeof result === "string") waiter.resolve(result);
      else waiter.reject(result);
    }
  }

  private run(): void {
    const started = Date.now();
    this.running = this.download()
      .then((file) => {
        this.failures = 0;
        note("model-ready", { path: file, ms: Date.now() - started });
        this.set({ phase: "ready", path: file });
        this.settleWaiters(file);
        return file;
      })
      .catch((error: Error) => {
        if (this.disposed) {
          this.settleWaiters(error);
          throw error;
        }
        const locked = error instanceof LockedError;
        if (!locked) this.failures += 1;
        const received = this.state.phase === "downloading" || this.state.phase === "failed" ? this.state.receivedBytes : 0;
        note("model-download-failed", { error: error.message, failures: this.failures }, true);
        this.set({ phase: "failed", receivedBytes: received, totalBytes: PHONON_MODEL.bytes, error: error.message });
        // A dictation waiting on the model rides out a blip (the download resumes in a few seconds) and
        // is told only after several failures in a row.
        if (!locked) {
          for (const waiter of this.waiters) waiter.failures += 1;
          const failed = this.waiters.filter((waiter) => waiter.failures >= WAITER_FAILURES);
          this.waiters = this.waiters.filter((waiter) => waiter.failures < WAITER_FAILURES);
          for (const waiter of failed) waiter.reject(error);
        }
        const delay = locked
          ? LOCK_RETRY_MS
          : this.waiters.length > 0
            ? WAITED_RETRY_MS
            : Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.max(0, this.failures - 1));
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          if (!this.running && this.current().phase !== "ready") this.run();
        }, delay);
        this.retryTimer.unref?.();
        throw error;
      })
      .finally(() => {
        this.running = null;
      });
    void this.running.catch(() => undefined);
  }

  private async download(): Promise<string> {
    const dir = modelDir();
    const target = modelPath();
    const partial = `${target}.partial`;
    await fs.mkdir(dir, { recursive: true });
    const release = await this.lock(`${target}.lock`);
    try {
      if (installed()) return target;
      await fs.rm(target, { force: true });
      await this.removeOldModels(dir);
      return await this.fetchInto(partial, target);
    } finally {
      await release();
    }
  }

  /** One downloader on this computer at a time. The lock file appears whole, with its owner, in one
   * step (a hard link of a file already written), so nobody reads it half-made. A lock whose process
   * is gone, or this process's when no host generation here holds it, is taken over. */
  private async lock(file: string): Promise<() => Promise<void>> {
    const token = `${process.pid}:${randomUUID()}`;
    const staged = `${file}.${process.pid}.${randomUUID().slice(0, 8)}`;
    await fs.writeFile(staged, token);
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await fs.link(staged, file);
          heldLocks.add(token);
          return async () => {
            heldLocks.delete(token);
            const held = await fs.readFile(file, "utf8").catch(() => "");
            if (held === token) await fs.rm(file, { force: true });
          };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const owner = await fs.readFile(file, "utf8").catch(() => "");
          const pid = Number.parseInt(owner.split(":")[0] ?? "", 10);
          const live = pid === process.pid ? heldLocks.has(owner) : pidAlive(pid);
          if (live) throw new LockedError();
          await fs.rm(file, { force: true });
        }
      }
      throw new LockedError();
    } finally {
      await fs.rm(staged, { force: true }).catch(() => undefined);
    }
  }

  private async removeOldModels(dir: string): Promise<void> {
    const keep = new Set([fileName, `${fileName}.partial`, `${fileName}.lock`]);
    for (const entry of await fs.readdir(dir).catch(() => [] as string[])) {
      if (keep.has(entry) || entry.startsWith(`${fileName}.lock.`) || !entry.startsWith("phonon-")) continue;
      await fs.rm(path.join(dir, entry), { force: true }).catch(() => undefined);
    }
  }

  private async fetchInto(partial: string, target: string): Promise<string> {
    let have = await fs.stat(partial).then((s) => s.size, () => 0);
    if (have > PHONON_MODEL.bytes) {
      await fs.rm(partial, { force: true });
      have = 0;
    }
    const url = phononModelUrl();
    const abort = new AbortController();
    this.abort = abort;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    const armStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => abort.abort(new ModelDownloadError("The download stalled.")), STALL_MS);
    };
    this.set({ phase: "downloading", receivedBytes: have, totalBytes: PHONON_MODEL.bytes });
    note("model-download", { url, resumeFrom: have });
    try {
      armStall();
      const response =
        have < PHONON_MODEL.bytes
          ? await fetch(url, { headers: have > 0 ? { Range: `bytes=${have}-` } : {}, signal: abort.signal })
          : null;
      const hash = createHash("sha256");
      if (response) {
        if (response.status === 404 || response.status === 403) {
          throw new ModelDownloadError(`The dictation model isn't available (HTTP ${response.status}).`);
        }
        if (!response.ok || !response.body) throw new ModelDownloadError(`The dictation model download failed (HTTP ${response.status}).`);
        // Append only when the server resumed exactly where the partial file ends.
        const range = response.headers.get("content-range");
        const resumed = response.status === 206 && have > 0 && range?.startsWith(`bytes ${have}-`) === true;
        if (!resumed) have = 0;
        const expected = PHONON_MODEL.bytes - have;
        const length = Number.parseInt(response.headers.get("content-length") ?? "", 10);
        if (Number.isFinite(length) && length !== expected) {
          throw new ModelDownloadError(`The dictation model download has the wrong size (${length}, expected ${expected}).`);
        }
        if (resumed) await hashFile(partial, hash);
        const out = await fs.open(partial, resumed ? "a" : "w");
        let received = have;
        let lastReport = 0;
        try {
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            armStall();
            received += chunk.byteLength;
            if (received > PHONON_MODEL.bytes) throw new ModelDownloadError("The dictation model download is larger than expected.");
            hash.update(chunk);
            for (let offset = 0; offset < chunk.byteLength; ) {
              const { bytesWritten } = await out.write(chunk, offset, chunk.byteLength - offset);
              if (bytesWritten <= 0) throw new ModelDownloadError("Writing the dictation model failed.");
              offset += bytesWritten;
            }
            if (received - lastReport >= 1 << 20 || received === PHONON_MODEL.bytes) {
              lastReport = received;
              this.set({ phase: "downloading", receivedBytes: received, totalBytes: PHONON_MODEL.bytes });
            }
          }
          await out.sync();
        } finally {
          await out.close();
        }
        // A clean end of stream can still be a truncated body: count it.
        if (received !== PHONON_MODEL.bytes) throw new ModelDownloadError(`The dictation model download ended early (${received} of ${PHONON_MODEL.bytes} bytes).`);
      } else {
        await hashFile(partial, hash);
      }
      // What is on disk, not what arrived, becomes the model.
      const onDisk = (await fs.stat(partial)).size;
      if (onDisk !== PHONON_MODEL.bytes) {
        await fs.rm(partial, { force: true });
        throw new ModelDownloadError(`The dictation model file is ${onDisk} bytes, not ${PHONON_MODEL.bytes}.`);
      }
      const actual = hash.digest("hex");
      if (actual !== PHONON_MODEL.sha256) {
        await fs.rm(partial, { force: true });
        throw new ModelDownloadError(`The dictation model download was corrupted (sha256 ${actual.slice(0, 12)}…).`);
      }
      await renameWithRetry(partial, target);
      return target;
    } catch (error) {
      const reason = abort.signal.aborted ? abort.signal.reason : error;
      if (reason instanceof ModelDownloadError) throw reason;
      throw new ModelDownloadError(`The dictation model download failed: ${(reason as Error)?.message ?? String(reason)}`);
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
      if (this.abort === abort) this.abort = null;
    }
  }
}

class LockedError extends ModelDownloadError {
  constructor() {
    super("Another Stella on this computer is downloading the dictation model.");
  }
}
