import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectImageMimeTypeFromBytes } from "../shared/image-mime.js";
import {
  type FileSearchAnswer,
  type FileSearchRequest,
  searchFilesInProcess,
} from "./file-search-fallback.js";
import { isolateToolProcessLaunch } from "./process-isolation.js";
import type { ToolContext, ToolProcessIdentity } from "./types.js";
import {
  readWorkspaceFileNoFollow,
  unlinkWorkspaceFileNoFollow,
  writeWorkspaceBytesNoFollow,
  type ReadBudget,
  type WorkspaceFileIdentity,
} from "./workspace-file-boundary.js";

/**
 * File access for a task whose tools run in a more privileged process than the task itself (the cloud executor and
 * code keeper are root; the task is `toolProcessIdentity`). Every byte read or written for such a task goes through a
 * helper process running as the task's user, so a path the task controls (a symlink swapped in between checks, a link
 * out of its workspace) reaches only what the task could already reach with its own shell. Inside the workspace the
 * helper still walks no-follow (workspace-file-boundary.ts), so the file tools never leave the workspace either.
 *
 * One helper per identity serves every call (a fresh process per call costs ~30 ms); it exits after a short idle.
 */

// An entry of its own in the cloud executor's bundle (cloud-builder scripts/sandbox-code.mjs), beside this module's chunk.
const ioScript = (): string => fileURLToPath(new URL("./identity-file-io-cli.ts", import.meta.url));

/** A read's byte limit; `imageMaxBytes` applies instead when the file's first bytes are an image. */
export type FileReadLimit = { maxBytes: number; imageMaxBytes?: number };

export type FileKind = "file" | "directory" | "other";

type IoRequest =
  | { op: "read"; filePath: string; workspaceRoot: string; limit: FileReadLimit; ownerCheck: boolean }
  | { op: "write"; filePath: string; workspaceRoot: string; exclusive: boolean; ownerCheck: boolean }
  | { op: "unlink"; filePath: string; workspaceRoot: string; ownerCheck: boolean }
  | { op: "exists"; filePath: string }
  | { op: "stat"; filePath: string }
  | { op: "readdir"; dirPath: string }
  | { op: "search"; search: FileSearchRequest };

type IoAnswer = {
  ok: boolean;
  error?: string;
  code?: string;
  path?: string;
  stat?: WorkspaceFileIdentity;
  exists?: boolean;
  kind?: FileKind;
  entries?: string[];
  search?: FileSearchAnswer;
};

/** One frame each way: a JSON line (`bytes` says how many raw bytes follow it), then those bytes. */
type Frame<T> = T & { id: number; bytes: number };

const HELPER_IDLE_MS = 30_000;
/** A call the helper hasn't answered by then ends it (and every call it holds); nothing is retried. */
const HELPER_CALL_DEADLINE_MS = 120_000;
const FRAME_HEADER_MAX_BYTES = 4 * 1024 * 1024;
const MAX_LISTED_ENTRIES = 2_000;
/** Search lines in one answer, as serialized: well under FRAME_HEADER_MAX_BYTES. */
const SEARCH_ANSWER_MAX_BYTES = 2 * 1024 * 1024;

const budgetOf = (limit: FileReadLimit): ReadBudget =>
  limit.imageMaxBytes === undefined
    ? limit.maxBytes
    : (head) => (detectImageMimeTypeFromBytes(head) ? limit.imageMaxBytes! : limit.maxBytes);

const identityOf = (stat: WorkspaceFileIdentity): WorkspaceFileIdentity => ({
  dev: stat.dev,
  ino: stat.ino,
  size: stat.size,
  mtimeMs: stat.mtimeMs,
  ctimeMs: stat.ctimeMs,
});

const kindOf = (stat: { isFile(): boolean; isDirectory(): boolean }): FileKind =>
  stat.isFile() ? "file" : stat.isDirectory() ? "directory" : "other";

const isInside = (candidate: string, root: string): boolean => {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/** The no-follow walk opens through /proc/self/fd; an error names the path the tool was given instead. */
const withRequestedPath = <T>(filePath: string, run: () => Promise<T>): Promise<T> =>
  run().catch((error: unknown) => {
    if (error instanceof Error) error.message = error.message.replace(/\/proc\/self\/fd\/\d+\/[^'"\s]*/gu, filePath);
    throw error;
  });

/** The identity a task's file I/O must run as, when that is not this process: else null (I/O stays in-process). */
export const taskIoIdentity = (context: ToolContext | undefined): ToolProcessIdentity | null => {
  const identity = context?.toolProcessIdentity;
  if (!identity) return null;
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  const gid = typeof process.getgid === "function" ? process.getgid() : undefined;
  if (uid === identity.uid && gid === identity.gid) return null;
  return identity;
};

/** Environment for a child running as the task: nothing of this process's own (the task can read its environment). */
export const taskChildEnv = (identity: ToolProcessIdentity): Record<string, string> => ({
  PATH: "/usr/local/bin:/usr/bin:/bin",
  HOME: identity.home,
});

/** Bytes from a pipe, kept as the chunks that came (never re-copied as they arrive), taken out in frames. */
class ChunkQueue {
  private chunks: Buffer[] = [];
  private head = 0;
  length = 0;
  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.length += chunk.length;
  }
  /** The offset of the first newline, or -1. */
  indexOfNewline(): number {
    let offset = 0;
    for (let index = 0; index < this.chunks.length; index += 1) {
      const chunk = this.chunks[index]!;
      const start = index === 0 ? this.head : 0;
      const found = chunk.indexOf(10, start);
      if (found >= 0) return offset + found - start;
      offset += chunk.length - start;
    }
    return -1;
  }
  take(count: number): Buffer {
    const out = Buffer.allocUnsafe(count);
    let filled = 0;
    while (filled < count) {
      const chunk = this.chunks[0]!;
      const available = chunk.length - this.head;
      const used = Math.min(available, count - filled);
      chunk.copy(out, filled, this.head, this.head + used);
      filled += used;
      this.head += used;
      if (this.head === chunk.length) {
        chunk.fill(0);
        this.chunks.shift();
        this.head = 0;
      }
    }
    this.length -= count;
    return out;
  }
  clear(): void {
    for (const chunk of this.chunks) chunk.fill(0);
    this.chunks = [];
    this.head = 0;
    this.length = 0;
  }
}

type Pending = {
  resolve: (value: { answer: IoAnswer; body: Buffer }) => void;
  reject: (error: Error) => void;
  maxBodyBytes: number;
  deadline: ReturnType<typeof setTimeout>;
};

type Helper = {
  call: (request: IoRequest, options: { input?: Uint8Array; maxBodyBytes?: number }) => Promise<{ answer: IoAnswer; body: Buffer }>;
};

const helpers = new Map<string, Helper>();

const refHandles = (child: ChildProcessWithoutNullStreams, held: boolean): void => {
  // Unreferenced while idle, so a waiting helper never keeps this process alive.
  for (const handle of [child, child.stdin, child.stdout, child.stderr] as Array<{ ref?: () => void; unref?: () => void }>) {
    if (held) handle.ref?.();
    else handle.unref?.();
  }
};

const startHelper = (key: string, identity: ToolProcessIdentity): Helper => {
  const launch = isolateToolProcessLaunch({
    command: process.execPath,
    commandArgs: [ioScript()],
    identity,
  });
  const child = spawn(launch.command, launch.args, {
    cwd: "/",
    env: { ...taskChildEnv(identity), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
    stdio: ["pipe", "pipe", "pipe"],
    ...(launch.nativeIdentity ? { uid: launch.nativeIdentity.uid, gid: launch.nativeIdentity.gid } : {}),
  });
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let ended = false;
  let stderr = "";
  const buffered = new ChunkQueue();
  let frame: { header: Frame<IoAnswer> } | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;

  const finish = (reason: string): void => {
    if (ended) return;
    ended = true;
    if (helpers.get(key) === helper) helpers.delete(key);
    if (idle) clearTimeout(idle);
    buffered.clear();
    const error = new Error(reason);
    for (const waiting of pending.values()) {
      clearTimeout(waiting.deadline);
      waiting.reject(error);
    }
    pending.clear();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  const settleIdle = (): void => {
    if (ended) return;
    if (idle) clearTimeout(idle);
    idle = null;
    if (pending.size > 0) {
      refHandles(child, true);
      return;
    }
    refHandles(child, false);
    idle = setTimeout(() => {
      if (pending.size === 0) {
        if (helpers.get(key) === helper) helpers.delete(key);
        child.stdin.end();
      }
    }, HELPER_IDLE_MS);
    idle.unref?.();
  };

  child.stdout.on("data", (chunk: Buffer) => {
    if (ended) return;
    buffered.push(chunk);
    for (;;) {
      if (!frame) {
        const newline = buffered.indexOfNewline();
        if (newline < 0 ? buffered.length > FRAME_HEADER_MAX_BYTES : newline + 1 > FRAME_HEADER_MAX_BYTES) {
          finish("The file helper sent an answer that is too large.");
          return;
        }
        if (newline < 0) return;
        // The helper runs as the task, so its answers are checked before anything here relies on them.
        let header: Frame<IoAnswer> | null = null;
        try {
          const parsed: unknown = JSON.parse(buffered.take(newline + 1).subarray(0, newline).toString("utf8"));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) header = parsed as Frame<IoAnswer>;
        } catch {
          header = null;
        }
        if (!header || typeof header.ok !== "boolean" || !Number.isSafeInteger(header.id)) {
          finish("The file helper sent an unreadable answer.");
          return;
        }
        const waiting = pending.get(header.id);
        if (!waiting || !Number.isSafeInteger(header.bytes) || header.bytes < 0 || header.bytes > waiting.maxBodyBytes) {
          // A helper answering past what was asked is not trusted with the rest.
          finish("The file helper sent more than the request allows.");
          return;
        }
        frame = { header };
      }
      if (buffered.length < frame.header.bytes) return;
      const { header } = frame;
      const body = buffered.take(header.bytes);
      frame = null;
      const waiting = pending.get(header.id)!;
      pending.delete(header.id);
      clearTimeout(waiting.deadline);
      if (header.ok === true) {
        waiting.resolve({ answer: header, body });
      } else {
        body.fill(0);
        const error = new Error(typeof header.error === "string" ? header.error : "The file helper failed.");
        if (typeof header.code === "string") (error as NodeJS.ErrnoException).code = header.code;
        waiting.reject(error);
      }
      settleIdle();
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-4_000);
  });
  child.stdin.on("error", () => undefined);
  child.once("error", (error) => finish(`The file helper didn't start: ${error.message}`));
  child.once("close", (code, signal) =>
    finish(stderr.trim() || `The file helper exited ${code ?? signal ?? "unexpectedly"}.`),
  );

  const helper: Helper = {
    call: (request, options) =>
      new Promise((resolve, reject) => {
        if (ended) {
          reject(new Error("The file helper has exited."));
          return;
        }
        const id = nextId++;
        const deadline = setTimeout(
          () => finish(`The file helper didn't answer within ${HELPER_CALL_DEADLINE_MS / 1000} s, so it was stopped.`),
          HELPER_CALL_DEADLINE_MS,
        );
        pending.set(id, { resolve, reject, maxBodyBytes: options.maxBodyBytes ?? 0, deadline });
        settleIdle();
        const input = options.input ? Buffer.from(options.input) : Buffer.alloc(0);
        child.stdin.write(Buffer.concat([Buffer.from(`${JSON.stringify({ id, bytes: input.length, ...request })}\n`), input]));
        input.fill(0);
      }),
  };
  settleIdle();
  return helper;
};

const runAsIdentity = async (
  identity: ToolProcessIdentity,
  request: IoRequest,
  options: { input?: Uint8Array; maxBodyBytes?: number } = {},
): Promise<{ answer: IoAnswer; body: Buffer }> => {
  const key = `${identity.uid}:${identity.gid}:${identity.home}`;
  let helper = helpers.get(key);
  if (!helper) {
    helper = startHelper(key, identity);
    helpers.set(key, helper);
  }
  return await helper.call(request, options);
};

export type ScopedFileRead = { path: string; bytes: Buffer; stat: WorkspaceFileIdentity };

/** Reads, writes and removes files inside a scoped tool workspace, as the task's user when it is not this process. */
export type ScopedFileAccess = Readonly<{
  root: string;
  read: (filePath: string, limit: FileReadLimit) => Promise<ScopedFileRead>;
  write: (filePath: string, content: string | Uint8Array, options?: { exclusive?: boolean }) => Promise<string>;
  unlink: (filePath: string) => Promise<string>;
  /** Whether anything (a symlink included) is at the path. */
  exists: (filePath: string) => Promise<boolean>;
}>;

/** File access for a tool call scoped to a workspace (`toolWorkspaceRoot`); null for an unscoped (desktop) call. */
export const scopedFileAccess = (context: ToolContext | undefined): ScopedFileAccess | null => {
  const root = context?.toolWorkspaceRoot?.trim();
  if (!root) return null;
  const identity = context?.toolProcessIdentity;
  const childIdentity = taskIoIdentity(context);
  // Files must be the task's own, except in folders whose filesystem decides itself who may write (the Drive view).
  const ownerCheck = (filePath: string): boolean =>
    Boolean(identity) && !(context?.toolIdentityWriteRoots ?? []).some((folder) => isInside(filePath, folder));
  const ownerFor = (filePath: string) =>
    identity && ownerCheck(filePath) ? { owner: { uid: identity.uid, gid: identity.gid } } : {};

  if (childIdentity) {
    return {
      root,
      read: (filePath, limit) =>
        withRequestedPath(filePath, async () => {
          const { answer, body } = await runAsIdentity(
            childIdentity,
            { op: "read", filePath, workspaceRoot: root, limit, ownerCheck: ownerCheck(filePath) },
            { maxBodyBytes: Math.max(limit.maxBytes, limit.imageMaxBytes ?? 0) },
          );
          return { path: answer.path ?? filePath, bytes: body, stat: answer.stat! };
        }),
      write: (filePath, content, options = {}) =>
        withRequestedPath(filePath, async () => {
          const { answer } = await runAsIdentity(
            childIdentity,
            {
              op: "write",
              filePath,
              workspaceRoot: root,
              exclusive: Boolean(options.exclusive),
              ownerCheck: ownerCheck(filePath),
            },
            { input: typeof content === "string" ? Buffer.from(content, "utf8") : content },
          );
          return answer.path ?? filePath;
        }),
      unlink: (filePath) =>
        withRequestedPath(filePath, async () => {
          const { answer } = await runAsIdentity(childIdentity, {
            op: "unlink",
            filePath,
            workspaceRoot: root,
            ownerCheck: ownerCheck(filePath),
          });
          return answer.path ?? filePath;
        }),
      exists: async (filePath) => (await runAsIdentity(childIdentity, { op: "exists", filePath })).answer.exists === true,
    };
  }

  return {
    root,
    read: (filePath, limit) =>
      withRequestedPath(filePath, async () => {
        const opened = await readWorkspaceFileNoFollow(filePath, root, budgetOf(limit), ownerFor(filePath));
        return { path: opened.path, bytes: opened.bytes, stat: identityOf(opened.stat) };
      }),
    write: (filePath, content, options = {}) =>
      withRequestedPath(filePath, () =>
        writeWorkspaceBytesNoFollow(filePath, root, typeof content === "string" ? Buffer.from(content, "utf8") : content, {
          ...(options.exclusive ? { exclusive: true } : {}),
          ...ownerFor(filePath),
        }),
      ),
    unlink: (filePath) => withRequestedPath(filePath, () => unlinkWorkspaceFileNoFollow(filePath, root, ownerFor(filePath))),
    exists: async (filePath) => await fs.lstat(filePath).then(() => true, () => false),
  };
};

/** Largest file the tools re-read whole in a scoped workspace (an edit's starting text, a memory file's note). */
export const SCOPED_FILE_MAX_BYTES = 16 * 1024 * 1024;

/** A whole-file reader for a scoped call (as the task when it is not this process); undefined for an unscoped one. */
export const scopedFileReader = (
  context: ToolContext | undefined,
): ((filePath: string) => Promise<Buffer>) | undefined => {
  const access = scopedFileAccess(context);
  return access
    ? async (filePath) => (await access.read(filePath, { maxBytes: SCOPED_FILE_MAX_BYTES })).bytes
    : undefined;
};

/** What is at a path, following links, as the task would see it: null when nothing is (or it can't be seen). */
export const statAsTask = async (context: ToolContext | undefined, filePath: string): Promise<FileKind | null> => {
  const identity = taskIoIdentity(context);
  if (!identity) return await fs.stat(filePath).then(kindOf, () => null);
  return await runAsIdentity(identity, { op: "stat", filePath }).then(
    ({ answer }) => answer.kind ?? null,
    () => null,
  );
};

/** A folder's entry names as the task would see them; empty when it can't be listed. */
export const listDirectoryAsTask = async (context: ToolContext | undefined, dirPath: string): Promise<string[]> => {
  const identity = taskIoIdentity(context);
  if (!identity) return await fs.readdir(dirPath).catch(() => []);
  return await runAsIdentity(identity, { op: "readdir", dirPath }).then(
    ({ answer }) => answer.entries ?? [],
    () => [],
  );
};

/** Grep without ripgrep, walking and reading the files as the task. */
export const searchFilesAsTask = async (
  context: ToolContext | undefined,
  search: FileSearchRequest,
): Promise<FileSearchAnswer> => {
  const identity = taskIoIdentity(context);
  if (!identity) return await searchFilesInProcess(search);
  const { answer } = await runAsIdentity(identity, { op: "search", search });
  return answer.search ?? { error: "The search didn't answer." };
};

const answerFor = async (request: IoRequest, input: Buffer): Promise<{ answer: IoAnswer; body?: Buffer }> => {
  // This process is the task's user: a file it owns is one the task owns.
  const self = { uid: process.getuid!(), gid: process.getgid!() };
  switch (request.op) {
    case "read": {
      const opened = await readWorkspaceFileNoFollow(
        request.filePath,
        request.workspaceRoot,
        budgetOf(request.limit),
        request.ownerCheck ? { owner: self } : {},
      );
      return { answer: { ok: true, path: opened.path, stat: identityOf(opened.stat) }, body: opened.bytes };
    }
    case "write": {
      const written = await writeWorkspaceBytesNoFollow(request.filePath, request.workspaceRoot, input, {
        ...(request.exclusive ? { exclusive: true } : {}),
        ...(request.ownerCheck ? { owner: self } : {}),
      });
      return { answer: { ok: true, path: written } };
    }
    case "unlink": {
      const removed = await unlinkWorkspaceFileNoFollow(
        request.filePath,
        request.workspaceRoot,
        request.ownerCheck ? { owner: self } : {},
      );
      return { answer: { ok: true, path: removed } };
    }
    case "exists":
      return { answer: { ok: true, exists: await fs.lstat(request.filePath).then(() => true, () => false) } };
    case "stat":
      return { answer: { ok: true, kind: kindOf(await fs.stat(request.filePath)) } };
    case "readdir":
      // ≤ 2,000 names of ≤ 255 bytes each (≤ 6× escaped): under FRAME_HEADER_MAX_BYTES.
      return { answer: { ok: true, entries: (await fs.readdir(request.dirPath)).slice(0, MAX_LISTED_ENTRIES) } };
    case "search": {
      const searched = await searchFilesInProcess(request.search);
      // Its lines ride in the answer line, whose size the host bounds; the results past this were never shown anyway.
      if ("results" in searched) {
        let size = 0;
        const kept: string[] = [];
        for (const line of searched.results) {
          size += Buffer.byteLength(JSON.stringify(line)) + 1;
          if (size > SEARCH_ANSWER_MAX_BYTES) break;
          kept.push(line);
        }
        return { answer: { ok: true, search: { results: kept } } };
      }
      return { answer: { ok: true, search: searched } };
    }
  }
};

/** The helper: frames in on stdin, answered in any order on stdout; it ends when stdin does. */
export const runIdentityFileIoCli = async (): Promise<void> => {
  const buffered = new ChunkQueue();
  let header: Frame<IoRequest> | null = null;
  let running = 0;
  let inputEnded = false;
  const send = (answer: Frame<IoAnswer>, body?: Buffer): void => {
    const out = Buffer.concat([Buffer.from(`${JSON.stringify(answer)}\n`), body ?? Buffer.alloc(0)]);
    process.stdout.write(out);
    body?.fill(0);
  };
  const exitWhenDone = (): void => {
    if (inputEnded && running === 0) process.stdout.end(() => process.exit(0));
  };
  const serve = async (request: Frame<IoRequest>, input: Buffer): Promise<void> => {
    running += 1;
    try {
      const { answer, body } = await answerFor(request, input);
      send({ ...answer, id: request.id, bytes: body?.length ?? 0 }, body);
    } catch (error) {
      const failure = error as NodeJS.ErrnoException;
      send({
        ok: false,
        id: request.id,
        bytes: 0,
        error: failure?.message ?? String(error),
        ...(failure?.code ? { code: failure.code } : {}),
      });
    } finally {
      input.fill(0);
      running -= 1;
      exitWhenDone();
    }
  };
  process.stdin.on("data", (chunk: Buffer) => {
    buffered.push(chunk);
    for (;;) {
      if (!header) {
        const newline = buffered.indexOfNewline();
        if (newline < 0) return;
        header = JSON.parse(buffered.take(newline + 1).subarray(0, newline).toString("utf8")) as Frame<IoRequest>;
      }
      if (buffered.length < header.bytes) return;
      const input = buffered.take(header.bytes);
      const request = header;
      header = null;
      void serve(request, input);
    }
  });
  process.stdin.on("end", () => {
    inputEnded = true;
    exitWhenDone();
  });
};