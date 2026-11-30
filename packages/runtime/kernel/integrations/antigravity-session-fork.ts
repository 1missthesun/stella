import crypto from "node:crypto";
import { copyFile, cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { ANTIGRAVITY_APP_DATA_DIR, antigravityTokenFile } from "./antigravity-cli-status.js";

/**
 * A copy of one Antigravity conversation in a home of its own, which a second CLI process resumes to answer something
 * off to the side (handoff notes) with the whole conversation in context, while the conversation's own process carries
 * on untouched.
 *
 * The CLI keeps each conversation in one SQLite file, `<home>/antigravity-acp/conversations/<id>.db` (WAL mode), and
 * that file alone is enough to resume it. Its steps are protobufs that name the conversation's id inside them, so the
 * copy keeps the id and gets its own `--gemini-dir` instead: the two processes never share a file. The copy is a read
 * snapshot taken through SQLite, which in WAL mode never blocks the live process's writes and holds only what it has
 * committed, so a turn in flight there leaves the copy whole.
 *
 * The sign-in goes with it: off macOS it is the home's token file, copied; on macOS it is in the Keychain, which every
 * home shares.
 */

const FORKS_DIR = path.join("stella", "forks");
/** A copy left by a process that never got to remove it (a crash, a forced quit) is removed after this long. */
const STALE_FORK_MS = 6 * 60 * 60_000;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

type SnapshotDatabase = { exec(sql: string): unknown; close(): unknown };
type SnapshotDatabaseCtor = new (file: string, options: Record<string, boolean>) => SnapshotDatabase;

const requireRuntime = createRequire(import.meta.url);

/** The worker runs on Bun or on Node (Electron); each has its own SQLite builtin and spells "read-only" its own way. */
const openReadOnly = (file: string): SnapshotDatabase => {
  if (process.versions.bun) {
    const { Database } = requireRuntime("bun:sqlite") as { Database: SnapshotDatabaseCtor };
    return new Database(file, { readonly: true });
  }
  const { DatabaseSync } = requireRuntime("node:sqlite") as { DatabaseSync: SnapshotDatabaseCtor };
  return new DatabaseSync(file, { readOnly: true });
};

const conversationFile = (home: string, sessionId: string) =>
  path.join(home, ANTIGRAVITY_APP_DATA_DIR, "conversations", `${sessionId}.db`);

const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;

const removeQuietly = async (directory: string) => {
  // Windows can hold a file a moment after the process that had it open exits.
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: unknown) => {
    console.warn("[antigravity-cli] couldn't remove a conversation copy", { directory, error: String(error) });
  });
};

const sweepStale = async (home: string) => {
  const root = path.join(home, FORKS_DIR);
  const names = await readdir(root).catch(() => [] as string[]);
  await Promise.all(
    names.map(async (name) => {
      const directory = path.join(root, name);
      const info = await stat(directory).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs > STALE_FORK_MS) await removeQuietly(directory);
    }),
  );
};

/** Whether the conversation `sessionId` is on this computer's disk to be copied. */
export const antigravitySessionOnDisk = async (home: string, sessionId: string): Promise<boolean> =>
  SESSION_ID.test(sessionId) && (await stat(conversationFile(home, sessionId)).then((info) => info.isFile(), () => false));

/**
 * Copies the conversation `sessionId` of `home` into a new home of its own and returns that home, or nothing when the
 * conversation isn't on this computer (it began on another one, say) or can't be read. The copy's `config` comes from
 * `home` when its process starts (see `antigravityForkConfig`), so it carries the profile written for that process.
 */
export const forkAntigravitySession = async (home: string, sessionId: string): Promise<string | undefined> => {
  if (!(await antigravitySessionOnDisk(home, sessionId))) return undefined;
  void sweepStale(home);
  const fork = path.join(home, FORKS_DIR, crypto.randomUUID());
  try {
    const conversations = path.join(fork, ANTIGRAVITY_APP_DATA_DIR, "conversations");
    await mkdir(conversations, { recursive: true, mode: 0o700 });
    const source = openReadOnly(conversationFile(home, sessionId));
    try {
      source.exec("PRAGMA busy_timeout = 5000");
      source.exec(`VACUUM INTO ${sqlString(path.join(conversations, `${sessionId}.db`))}`);
    } finally {
      source.close();
    }
    await copyFile(antigravityTokenFile(home), antigravityTokenFile(fork)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    return fork;
  } catch (error) {
    console.warn("[antigravity-cli] couldn't copy the conversation; writing it out instead", { sessionId, error: String(error) });
    await removeQuietly(fork);
    return undefined;
  }
};

/** Gives the copy `fork` the CLI settings, agents and Stella tool config of `home`, as written for its process. */
export const antigravityForkConfig = async (home: string, fork: string): Promise<void> => {
  await cp(path.join(home, "config"), path.join(fork, "config"), { recursive: true, force: true });
};

export const removeAntigravityFork = (fork: string): Promise<void> => removeQuietly(fork);
