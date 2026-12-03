/**
 * Bun has no `node:sqlite`, so pi-durable's own Node adapter cannot load in
 * the desktop runtime.
 *
 * bun:sqlite is synchronous, so a conversation database runs on its own thread
 * (`BunSqliteThreadDatabase`): every read, write and fsync it does would otherwise hold the
 * runtime's only JavaScript thread, and with it every task, socket, claim and reply. On a busy
 * disk one COMMIT (whose automatic WAL checkpoint fsyncs), WAL restart (which fsyncs the WAL
 * header) or uncached page read takes seconds; 40 tasks on omarchy measured 30–50 s of every
 * minute frozen that way. `BunSqliteDatabase` runs on the caller's thread and is kept for
 * in-memory databases and for when a thread can't start.
 */
import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Worker } from "node:worker_threads";
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/pi-durable/storage/sqlite";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { snapshotBeforePiUpgrade, stepBackPiSchema } from "./pi-snapshot.ts";
import { takeWriterLock } from "./writer-lock.ts";

const WAL_AUTO_CHECKPOINT_PAGES = 1_000;
const BUSY_TIMEOUT_MS = 5_000;
const ignore = () => {};

class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;

  run<T>(operation: () => T): Promise<Awaited<T>> {
    if (this.pending > 0) return this.enqueue(operation);
    try {
      return Promise.resolve(operation()) as Promise<Awaited<T>>;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  runAsync<T>(operation: () => Promise<T>): Promise<T> {
    if (this.pending > 0) return this.enqueue(operation);
    this.pending++;
    const { promise: barrier, resolve: release } = Promise.withResolvers<void>();
    this.tail = barrier;
    let started: Promise<T>;
    try {
      started = operation();
    } catch (error) {
      started = Promise.reject(error);
    }
    return started.finally(() => {
      this.pending--;
      release();
    });
  }

  private enqueue<T>(operation: () => T): Promise<Awaited<T>> {
    this.pending++;
    const settled = this.tail.then(operation).finally(() => {
      this.pending--;
    }) as Promise<Awaited<T>>;
    this.tail = settled.then(ignore, ignore);
    return settled;
  }
}

const STATEMENT_CACHE_SIZE = 256;

/** bun:sqlite returns BLOBs as Uint8Array and integers as numbers (or bigint with safeIntegers). */
const bindings = (params: readonly SqliteValue[]): SQLQueryBindings[] => params as SQLQueryBindings[];

abstract class BunSqliteExecutor implements SqliteExecutor {
  constructor(
    protected readonly database: Database,
    protected readonly statements: Map<string, Statement>,
  ) {}

  protected abstract runOperation<T>(operation: () => T): Promise<Awaited<T>>;

  exec(sql: string): Promise<void> {
    return this.runOperation(() => {
      this.database.run(sql);
    });
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.runOperation(() => {
      this.statement(sql).run(...bindings(params));
    });
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.runOperation(() => Number(this.statement(sql).run(...bindings(params)).changes));
  }

  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.runOperation(() => (this.statement(sql).get(...bindings(params)) ?? undefined) as T | undefined);
  }

  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.runOperation(() => this.statement(sql).all(...bindings(params)) as T[]);
  }

  private statement(sql: string): Statement {
    let statement = this.statements.get(sql);
    if (statement === undefined) {
      statement = this.database.prepare(sql);
    } else {
      this.statements.delete(sql);
    }
    this.statements.set(sql, statement);
    while (this.statements.size > STATEMENT_CACHE_SIZE) {
      const oldest = this.statements.keys().next().value;
      if (oldest === undefined) break;
      this.statements.get(oldest)?.finalize();
      this.statements.delete(oldest);
    }
    return statement;
  }
}

class BunSqliteTransaction extends BunSqliteExecutor {
  constructor(
    database: Database,
    statements: Map<string, Statement>,
    private readonly scope: { active: boolean },
  ) {
    super(database, statements);
  }

  protected async runOperation<T>(operation: () => T): Promise<Awaited<T>> {
    if (!this.scope.active) throw new Error("SQLite transaction handle is no longer active");
    return (await operation()) as Awaited<T>;
  }
}

export class BunSqliteDatabase extends BunSqliteExecutor implements SqliteDatabase {
  private readonly access = new SerialQueue();
  private closed = false;

  constructor(database: Database) {
    super(database, new Map());
  }

  protected runOperation<T>(operation: () => T): Promise<Awaited<T>> {
    return this.access.run(operation);
  }

  transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.access.runAsync(async () => {
      this.database.run("BEGIN IMMEDIATE");
      const scope = { active: true };
      try {
        const result = await callback(new BunSqliteTransaction(this.database, this.statements, scope));
        scope.active = false;
        this.database.run("COMMIT");
        return result;
      } catch (error) {
        scope.active = false;
        try {
          this.database.run("ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "SQLite transaction failed and rollback failed");
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.access.run(() => {
      if (this.closed) return;
      this.closed = true;
      for (const statement of this.statements.values()) statement.finalize();
      this.statements.clear();
      try {
        this.database.run("PRAGMA wal_checkpoint(TRUNCATE)");
      } finally {
        this.database.close();
      }
    });
  }
}

type ThreadRequest = {
  id: number;
  op: "open" | "exec" | "run" | "runCounted" | "get" | "all" | "close";
  sql?: string;
  params?: SqliteValue[];
};

type ThreadError = { name?: string; message: string; code?: unknown; errno?: unknown };

type ThreadReply = { id: number; value?: unknown; error?: ThreadError };

/**
 * The database thread: one connection, the same pragmas and statement cache as the in-thread
 * adapter, and requests answered in the order they arrive. SQLite's busy handler and automatic
 * WAL checkpoint (with its fsyncs) run here, where waiting holds no one else.
 */
const THREAD_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { Database } = require("bun:sqlite");
const { path, busyTimeoutMs, autoCheckpointPages, cacheSize } = workerData;
let database = null;
const statements = new Map();
const statement = (sql) => {
  let found = statements.get(sql);
  if (found === undefined) found = database.prepare(sql);
  else statements.delete(sql);
  statements.set(sql, found);
  while (statements.size > cacheSize) {
    const oldest = statements.keys().next().value;
    if (oldest === undefined) break;
    statements.get(oldest).finalize();
    statements.delete(oldest);
  }
  return found;
};
const answer = (request) => {
  const params = request.params || [];
  switch (request.op) {
    case "open":
      database = new Database(path, { create: true, strict: true });
      database.run("PRAGMA busy_timeout = " + busyTimeoutMs);
      database.run("PRAGMA journal_mode = WAL");
      database.run("PRAGMA synchronous = NORMAL");
      database.run("PRAGMA wal_autocheckpoint = " + autoCheckpointPages);
      return undefined;
    case "exec":
      database.run(request.sql);
      return undefined;
    case "run":
      statement(request.sql).run(...params);
      return undefined;
    case "runCounted":
      return Number(statement(request.sql).run(...params).changes);
    case "get":
      return statement(request.sql).get(...params) ?? undefined;
    case "all":
      return statement(request.sql).all(...params);
    case "close": {
      if (!database) return undefined;
      for (const found of statements.values()) found.finalize();
      statements.clear();
      const closing = database;
      database = null;
      try {
        closing.run("PRAGMA wal_checkpoint(TRUNCATE)");
      } finally {
        closing.close();
      }
      return undefined;
    }
  }
  throw new Error("Unknown database request " + request.op);
};
parentPort.on("message", (request) => {
  let reply;
  try {
    if (!database && request.op !== "open" && request.op !== "close") throw new Error("SQLite database is closed");
    reply = { id: request.id, value: answer(request) };
  } catch (error) {
    reply = {
      id: request.id,
      error: {
        name: error && error.name,
        message: String((error && error.message) || error),
        code: error && error.code,
        errno: error && error.errno,
      },
    };
  }
  parentPort.postMessage(reply);
});
`;

const threadError = (error: ThreadError): Error => {
  const rebuilt = new Error(error.message) as Error & { code?: unknown; errno?: unknown };
  if (error.name) rebuilt.name = error.name;
  if (error.code !== undefined) rebuilt.code = error.code;
  if (error.errno !== undefined) rebuilt.errno = error.errno;
  return rebuilt;
};

/** One database thread. A thread that dies fails what it was answering; the adapter starts a new one for later work. */
class DatabaseThread {
  private readonly worker: Worker;
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private nextId = 0;
  private stopped: Error | undefined;

  constructor(path: string, onStopped: (thread: DatabaseThread) => void) {
    this.worker = new Worker(THREAD_SOURCE, {
      eval: true,
      name: "sqlite-database",
      workerData: { path, busyTimeoutMs: BUSY_TIMEOUT_MS, autoCheckpointPages: WAL_AUTO_CHECKPOINT_PAGES, cacheSize: STATEMENT_CACHE_SIZE },
    });
    // The thread keeps the process alive only while it owes an answer, as a database on this thread would.
    this.worker.unref();
    this.worker.on("message", (reply: ThreadReply) => {
      const waiter = this.waiting.get(reply.id);
      if (!waiter) return;
      this.waiting.delete(reply.id);
      if (this.waiting.size === 0) this.worker.unref();
      if (reply.error) waiter.reject(threadError(reply.error));
      else waiter.resolve(reply.value);
    });
    const stop = (reason: Error) => {
      if (this.stopped) return;
      this.stopped = reason;
      for (const waiter of this.waiting.values()) waiter.reject(reason);
      this.waiting.clear();
      onStopped(this);
    };
    this.worker.on("error", (error) =>
      stop(new Error(`The SQLite database thread failed: ${error instanceof Error ? error.message : String(error)}`)),
    );
    this.worker.on("exit", (code) => stop(new Error(`The SQLite database thread exited (${code}).`)));
  }

  get alive(): boolean {
    return !this.stopped;
  }

  request<T>(op: ThreadRequest["op"], sql?: string, params?: SqliteValue[]): Promise<T> {
    if (this.stopped) return Promise.reject(this.stopped);
    const id = this.nextId++;
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
    if (this.waiting.size === 1) this.worker.ref();
    this.worker.postMessage({ id, op, ...(sql === undefined ? {} : { sql }), ...(params?.length ? { params } : {}) } satisfies ThreadRequest);
    return promise;
  }

  terminate(): Promise<unknown> {
    this.stopped ??= new Error("SQLite database is closed");
    return this.worker.terminate();
  }
}

class BunSqliteThreadTransaction implements SqliteExecutor {
  constructor(
    private readonly thread: DatabaseThread,
    private readonly scope: { active: boolean },
  ) {}

  private send<T>(op: ThreadRequest["op"], sql: string, params: SqliteValue[]): Promise<T> {
    if (!this.scope.active) return Promise.reject(new Error("SQLite transaction handle is no longer active"));
    return this.thread.request<T>(op, sql, params);
  }

  exec(sql: string): Promise<void> {
    return this.send("exec", sql, []);
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.send("run", sql, params);
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.send("runCounted", sql, params);
  }

  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.send("get", sql, params);
  }

  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.send("all", sql, params);
  }
}

/**
 * A conversation database on its own thread. Requests go to the thread in call order; a
 * transaction holds back other work (as `SqliteDatabase` requires) with the same queue as the
 * in-thread adapter. If the thread dies, its open transaction is gone with its connection (SQLite
 * keeps no uncommitted frame), the calls it owed fail, and the next call opens a new thread.
 */
export class BunSqliteThreadDatabase implements SqliteDatabase {
  private readonly access = new SerialQueue();
  private thread: DatabaseThread | undefined;
  private opened: Promise<DatabaseThread> | undefined;
  private closed = false;

  constructor(private readonly path: string) {}

  /** The live thread, opening the database on a new one when there is none. */
  private live(): Promise<DatabaseThread> {
    if (this.closed) return Promise.reject(new Error("SQLite database is closed"));
    if (this.thread?.alive && this.opened) return this.opened;
    const thread = new DatabaseThread(this.path, (stopped) => {
      if (this.thread !== stopped) return;
      this.thread = undefined;
      this.opened = undefined;
    });
    this.thread = thread;
    const opened = thread.request<void>("open").then(() => thread);
    this.opened = opened;
    opened.catch(() => {
      if (this.opened !== opened) return;
      this.thread = undefined;
      this.opened = undefined;
      void thread.terminate();
    });
    return opened;
  }

  /** Opens the database (pragmas included), so a database that can't open fails here. */
  open(): Promise<void> {
    return this.access.run(() => this.live().then(ignore));
  }

  private send<T>(op: ThreadRequest["op"], sql: string, params: SqliteValue[]): Promise<T> {
    return this.access.run(() => this.live().then((thread) => thread.request<T>(op, sql, params)));
  }

  exec(sql: string): Promise<void> {
    return this.send("exec", sql, []);
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.send("run", sql, params);
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.send("runCounted", sql, params);
  }

  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.send("get", sql, params);
  }

  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.send("all", sql, params);
  }

  transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.access.runAsync(async () => {
      const thread = await this.live();
      await thread.request("exec", "BEGIN IMMEDIATE");
      const scope = { active: true };
      try {
        const result = await callback(new BunSqliteThreadTransaction(thread, scope));
        scope.active = false;
        await thread.request("exec", "COMMIT");
        return result;
      } catch (error) {
        scope.active = false;
        // A thread that died took its connection, and with it the transaction.
        if (!thread.alive) throw error;
        try {
          await thread.request("exec", "ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "SQLite transaction failed and rollback failed");
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.access.run(async () => {
      if (this.closed) return;
      this.closed = true;
      const thread = this.thread;
      this.thread = undefined;
      this.opened = undefined;
      if (!thread?.alive) return;
      try {
        await thread.request("close");
      } finally {
        await thread.terminate();
      }
    });
  }
}

async function openInThread(path: string): Promise<BunSqliteDatabase> {
  const database = new Database(path, { create: true, strict: true });
  const adapter = new BunSqliteDatabase(database);
  try {
    await adapter.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    await adapter.exec("PRAGMA journal_mode = WAL");
    await adapter.exec("PRAGMA synchronous = NORMAL");
    await adapter.exec(`PRAGMA wal_autocheckpoint = ${WAL_AUTO_CHECKPOINT_PAGES}`);
    return adapter;
  } catch (error) {
    await adapter.close().catch(ignore);
    throw error;
  }
}

export async function openBunSqliteDatabase(path: string): Promise<SqliteDatabase> {
  if (path === ":memory:") return openInThread(path);
  await mkdir(dirname(path), { recursive: true });
  const adapter = new BunSqliteThreadDatabase(path);
  try {
    await adapter.open();
    return adapter;
  } catch {
    // No thread could open it: open it on this thread, as before, which also throws the
    // database's own error when the file is the problem.
    await adapter.close().catch(ignore);
    return openInThread(path);
  }
}

/**
 * Open a conversation database for pi-durable, as its only writer (`writer-lock.ts`): the lock is taken before
 * anything reads or migrates the file and let go once the database is closed.
 */
export async function openBunSqliteStorage(path: string): Promise<SqliteStorage> {
  if (path !== ":memory:") await mkdir(dirname(path), { recursive: true });
  const release = path === ":memory:" ? ignore : await takeWriterLock(path);
  try {
    await snapshotBeforePiUpgrade(path);
    if ((await stepBackPiSchema(path)) === "stepped-back") console.warn(`[pi] ${path}: stepped back from pi-durable 1.8's storage`);
    const database = await openBunSqliteDatabase(path);
    const close = database.close.bind(database);
    database.close = () => close().finally(release);
    return await SqliteStorage.open(database);
  } catch (error) {
    release();
    throw error;
  }
}
