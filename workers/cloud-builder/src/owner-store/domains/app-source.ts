import {
  UPDATE_PREPARER_STALE_MS,
  UPDATE_REQUEST_TTL_MS,
  type AppSourceCalls,
  type AppSourceForkRemote,
  type AppSourceRemote,
  type AppSourceUpdate,
  type AppSourceUpdateRequest,
  type AppSourceViews,
} from "@stella/contracts/backend/app-source";
import { log } from "../../build-session/shared/keys.js";
import { array, boolean, empty, nullable, object, optional, string } from "../args.js";
import { RpcError } from "../errors.js";
import { enforceOwnerRateLimit } from "../rate-limit.js";
import type { OwnerContext, OwnerDbReader, OwnerDomain } from "../registry.js";

const UPSTREAM_REPO = "upstream";
const TOKEN_TTL_SECONDS = 60 * 60;
const FORK_RETRY_MS = 2_000;
// Artifacts takes minutes to make a fork (2-4 seen in prod), so asking again every couple of seconds only adds load.
const FORK_PREPARING_RETRY_MS = 15_000;
const PREP_KEEP = 16;
const PREP_KEEP_MS = 14 * 24 * 60 * 60_000;
// Far more than one account's live requests in a day; the cap only bounds what a misbehaving device can add.
const REQUESTS_KEEP = 32;

export const APP_SOURCE_MIGRATION = {
  id: "app-source.1-fork",
  statements: [
    `CREATE TABLE app_source_fork (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       name TEXT NOT NULL,
       remote TEXT NOT NULL,
       default_branch TEXT NOT NULL,
       created_at INTEGER NOT NULL
     )`,
  ],
};

export const APP_SOURCE_WEB_RENDERER_MIGRATION = {
  id: "app-source.2-web-renderer",
  statements: [
    `CREATE TABLE web_renderer (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       tree_sha TEXT NOT NULL,
       previous_tree_sha TEXT,
       uploaded_at INTEGER NOT NULL
     )`,
  ],
};

export const APP_SOURCE_FORK_PUSH_MIGRATION = {
  id: "app-source.3-fork-push",
  statements: [
    `CREATE TABLE app_source_fork_push (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       tip TEXT NOT NULL,
       pushed_at INTEGER NOT NULL
     )`,
  ],
};

export const APP_SOURCE_UPDATE_MIGRATION = {
  id: "app-source.4-update",
  statements: [
    `CREATE TABLE app_source_update (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       version TEXT NOT NULL,
       preparer_device_id TEXT,
       preparer_device TEXT,
       preparer_base TEXT,
       preparer_at INTEGER,
       result_sha TEXT,
       result_base TEXT,
       result_device_id TEXT,
       result_device TEXT,
       unresolved TEXT,
       apply_device_id TEXT,
       apply_device TEXT,
       apply_targets TEXT,
       apply_at INTEGER,
       updated_at INTEGER NOT NULL
     )`,
  ],
};

// One account is one Stella on every computer: an Update applies to all of them (no per-computer targets), and
// whether new versions go in by themselves is the account's choice, not each computer's.
export const APP_SOURCE_ACCOUNT_WIDE_MIGRATION = {
  id: "app-source.5-account-wide",
  statements: [
    "ALTER TABLE app_source_update DROP COLUMN apply_targets",
    `CREATE TABLE app_source_settings (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       auto_update INTEGER NOT NULL,
       updated_at INTEGER NOT NULL
     )`,
  ],
};

// Preparing a version (merge claim and result) and delivering an Update are separate: one row per version for each,
// so a claim or result for one release, or a later request for another, can't wipe a request an offline computer has
// yet to see.
export const APP_SOURCE_UPDATE_DELIVERY_MIGRATION = {
  id: "app-source.6-update-delivery",
  statements: [
    `CREATE TABLE app_source_update_prep (
       version TEXT PRIMARY KEY,
       preparer_device_id TEXT,
       preparer_device TEXT,
       preparer_base TEXT,
       preparer_at INTEGER,
       result_sha TEXT,
       result_base TEXT,
       result_device_id TEXT,
       result_device TEXT,
       unresolved TEXT,
       updated_at INTEGER NOT NULL
     )`,
    `INSERT INTO app_source_update_prep (version, preparer_device_id, preparer_device, preparer_base, preparer_at,
       result_sha, result_base, result_device_id, result_device, unresolved, updated_at)
     SELECT version, preparer_device_id, preparer_device, preparer_base, preparer_at,
       result_sha, result_base, result_device_id, result_device, unresolved, updated_at FROM app_source_update`,
    `CREATE TABLE app_source_update_request (
       version TEXT PRIMARY KEY,
       device_id TEXT NOT NULL,
       device TEXT NOT NULL,
       requested_at INTEGER NOT NULL
     )`,
    `INSERT INTO app_source_update_request (version, device_id, device, requested_at)
     SELECT version, apply_device_id, COALESCE(apply_device, ''), apply_at FROM app_source_update
     WHERE apply_device_id IS NOT NULL AND apply_at IS NOT NULL`,
    "DROP TABLE app_source_update",
  ],
};

export const webRendererPrefix = (forkName: string) => `web-renderers/${forkName}/`;
export const TREE_SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

type ForkRow = { name: string; remote: string; default_branch: string };

const artifactsCode = (error: unknown): string | null =>
  error instanceof Error && error.name === "ArtifactsError"
    ? String((error as { code?: unknown }).code ?? "")
    : null;

const forkName = async (ownerId: string): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`stella-app-fork-v1\0${ownerId}`)),
  );
  return `u-${[...digest.slice(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

const unavailable = (message: string, retryAfterMs = FORK_RETRY_MS) =>
  new RpcError("UNAVAILABLE", message, { retryable: true, retryAfterMs });

const preparing = () =>
  unavailable("Your copy of Stella's source is still being prepared.", FORK_PREPARING_RETRY_MS);

const withRepo = async <T>(artifacts: Artifacts, name: string, work: (repo: ArtifactsRepo) => Promise<T>): Promise<T> => {
  let repo: ArtifactsRepo;
  try {
    repo = await artifacts.get(name);
  } catch (error) {
    const code = artifactsCode(error);
    if (code === "FORK_IN_PROGRESS" || code === "CREATE_IN_PROGRESS") throw preparing();
    if (code === "NOT_FOUND" && name === UPSTREAM_REPO) {
      throw unavailable("Stella's source has not been published yet.");
    }
    throw error;
  }
  try {
    return await work(repo);
  } finally {
    (repo as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.();
  }
};

const mintToken = async (repo: ArtifactsRepo, scope: "read" | "write") => {
  const minted = await repo.createToken(scope, TOKEN_TTL_SECONDS);
  return { token: minted.plaintext, expiresAt: Date.parse(minted.expiresAt) };
};

const readFork = (db: OwnerDbReader): ForkRow | null =>
  db.one<ForkRow>("SELECT name, remote, default_branch FROM app_source_fork WHERE id = 1");

// The owner's fork row, making the fork first when there is none (`fresh`: made by this call).
const ensureFork = async (ctx: OwnerContext): Promise<{ row: ForkRow; fresh: boolean }> => {
  const existing = readFork(ctx.db);
  if (existing) return { row: existing, fresh: false };
  const artifacts = ctx.env.ARTIFACTS;
  const name = await forkName(ctx.ownerId);
  let fork: ForkRow;
  let createdToken: string | null = null;
  try {
    const created = await withRepo(artifacts, UPSTREAM_REPO, (upstream) =>
      upstream.fork(name, { defaultBranchOnly: true, readOnly: false }),
    );
    fork = { name: created.name, remote: created.remote, default_branch: created.defaultBranch };
    createdToken = created.token;
  } catch (error) {
    const code = artifactsCode(error);
    if (code === "FORK_IN_PROGRESS" || code === "CREATE_IN_PROGRESS") throw preparing();
    if (code !== "ALREADY_EXISTS") {
      log("error", "app_source_fork_failed", { code, message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    // Made by an earlier call that didn't get to record it. Right after a delete of the same name it can answer
    // not found for a moment; the device's retry finds it.
    const info = await withRepo(artifacts, name, (repo) => repo.info()).catch(() => null);
    if (!info) throw preparing();
    fork = { name: info.name, remote: info.remote, default_branch: info.defaultBranch };
  }
  if (createdToken) {
    // The token a fork comes with is never handed out. Revoking it is tidiness, not something to fail the fork
    // over: a fork made seconds after its name was deleted can answer not found here for a moment.
    const token = createdToken;
    await withRepo(artifacts, name, (repo) => repo.revokeToken(token)).catch((error: unknown) =>
      log("info", "app_source_fork_token_revoke_failed", {
        fork: name,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  ctx.db.run(
    "INSERT OR IGNORE INTO app_source_fork (id, name, remote, default_branch, created_at) VALUES (1, ?, ?, ?, ?)",
    fork.name,
    fork.remote,
    fork.default_branch,
    ctx.now,
  );
  return { row: readFork(ctx.db) ?? fork, fresh: true };
};

const upstreamRemote = (artifacts: Artifacts): Promise<AppSourceRemote> =>
  withRepo(artifacts, UPSTREAM_REPO, async (repo) => ({
    remote: (await repo.info()).remote,
    ...(await mintToken(repo, "read")),
  }));

// A write token for the owner's fork, or null when its repo is gone (deleted by a cleanup, or out of band). With
// `dropMissing` the row goes too, so the next device that needs a fork makes a fresh one instead of every call
// failing NOT_FOUND.
const forkToken = async (ctx: OwnerContext, fork: ForkRow, dropMissing: boolean) => {
  try {
    return await withRepo(ctx.env.ARTIFACTS, fork.name, (repo) => mintToken(repo, "write"));
  } catch (error) {
    if (artifactsCode(error) !== "NOT_FOUND") throw error;
    if (dropMissing) {
      log("info", "app_source_fork_missing", { fork: fork.name });
      ctx.db.run("DELETE FROM app_source_fork WHERE id = 1 AND name = ?", fork.name);
    }
    return null;
  }
};

const forkRemote = async (ctx: OwnerContext, create: boolean): Promise<AppSourceForkRemote | null> => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const existing = readFork(ctx.db);
    const fork = create ? await ensureFork(ctx) : existing && { row: existing, fresh: false };
    if (!fork) return null;
    const { row } = fork;
    // A fork made just now that can't be read yet is still settling, not gone: the device retries.
    const token = fork.fresh ? await forkToken(ctx, row, false).catch(() => null) : await forkToken(ctx, row, true);
    if (token) return { name: row.name, remote: row.remote, defaultBranch: row.default_branch, ...token };
    if (!create) return null;
    if (fork.fresh) break;
  }
  throw preparing();
};

const limitAccess = (ctx: OwnerContext) =>
  enforceOwnerRateLimit(ctx.db, ctx.now, "appSource.access", { count: 60, windowMs: 60_000 }, "Too many source requests. Please wait a moment.");

// Makes the owner's fork when there is none: a device calls this only when it has changes of its own to push (and
// desktops from before appSource.remotes call it on every update check, so they keep getting the fork they expect).
const access = async (ctx: OwnerContext): Promise<AppSourceCalls["appSource.access"]["result"]> => {
  limitAccess(ctx);
  const fork = await forkRemote(ctx, true);
  if (!fork) throw preparing();
  return { fork, upstream: await upstreamRemote(ctx.env.ARTIFACTS) };
};

// What a device reads: published Stella, and the owner's fork only if one exists. Most owners never change Stella,
// and every fork is billed as a full copy of the source, so reading never makes one.
const remotes = async (ctx: OwnerContext): Promise<AppSourceCalls["appSource.remotes"]["result"]> => {
  limitAccess(ctx);
  return { fork: await forkRemote(ctx, false), upstream: await upstreamRemote(ctx.env.ARTIFACTS) };
};

const forkNameOf = (db: OwnerDbReader) =>
  db.one<{ name: string }>("SELECT name FROM app_source_fork WHERE id = 1")?.name ?? null;

const webRenderer = (ctx: OwnerContext): AppSourceCalls["appSource.webRenderer"]["result"] => {
  const fork = forkNameOf(ctx.db);
  const row = ctx.db.one<{ tree_sha: string }>("SELECT tree_sha FROM web_renderer WHERE id = 1");
  return fork && row ? { path: `u/${fork}/${row.tree_sha}/` } : null;
};

const recordWebRenderer = (ctx: OwnerContext, args: unknown): { retired: string | null } => {
  const { treeSha } = object({ treeSha: string({ pattern: TREE_SHA_PATTERN }) })(args);
  const row = ctx.db.one<{ tree_sha: string; previous_tree_sha: string | null }>(
    "SELECT tree_sha, previous_tree_sha FROM web_renderer WHERE id = 1",
  );
  if (row?.tree_sha === treeSha) return { retired: null };
  ctx.db.run(
    `INSERT INTO web_renderer (id, tree_sha, previous_tree_sha, uploaded_at) VALUES (1, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET tree_sha = excluded.tree_sha,
       previous_tree_sha = excluded.previous_tree_sha, uploaded_at = excluded.uploaded_at`,
    treeSha,
    row?.tree_sha ?? null,
    ctx.now,
  );
  const retired = row?.previous_tree_sha ?? null;
  return { retired: retired && retired !== treeSha ? retired : null };
};

const forkPushed = (
  ctx: OwnerContext,
  args: AppSourceCalls["appSource.forkPushed"]["args"],
): AppSourceCalls["appSource.forkPushed"]["result"] => {
  enforceOwnerRateLimit(ctx.db, ctx.now, "appSource.forkPushed", { count: 30, windowMs: 60_000 }, "Too many source pushes. Please wait a moment.");
  const last = ctx.db.one<{ pushed_at: number }>("SELECT pushed_at FROM app_source_fork_push WHERE id = 1");
  const pushedAt = Math.max(ctx.now, (last?.pushed_at ?? 0) + 1);
  ctx.db.run(
    `INSERT INTO app_source_fork_push (id, tip, pushed_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET tip = excluded.tip, pushed_at = excluded.pushed_at`,
    args.tip,
    pushedAt,
  );
  return { pushedAt };
};

const forkPush = (db: OwnerDbReader): AppSourceViews["appSource.fork"]["result"] => {
  const row = db.one<{ tip: string; pushed_at: number }>("SELECT tip, pushed_at FROM app_source_fork_push WHERE id = 1");
  return { tip: row?.tip ?? null, pushedAt: row?.pushed_at ?? null };
};

type PrepRow = {
  version: string;
  preparer_device_id: string | null;
  preparer_device: string | null;
  preparer_base: string | null;
  preparer_at: number | null;
  result_sha: string | null;
  result_base: string | null;
  result_device_id: string | null;
  result_device: string | null;
  unresolved: string | null;
  updated_at: number;
};

type RequestRow = { version: string; device_id: string; device: string; requested_at: number };

const parseList = (text: string | null): string[] | null => {
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null;
  } catch {
    return null;
  }
};

const requestOf = (row: RequestRow): AppSourceUpdateRequest => ({
  version: row.version,
  deviceId: row.device_id,
  device: row.device,
  at: row.requested_at,
});

const updateOf = (version: string, row: PrepRow | null, request: RequestRow | null): AppSourceUpdate => ({
  version,
  preparer:
    row?.preparer_device_id && row.preparer_base
      ? {
          deviceId: row.preparer_device_id,
          device: row.preparer_device ?? "",
          base: row.preparer_base,
          at: row.preparer_at ?? row.updated_at,
        }
      : null,
  result:
    row?.result_sha && row.result_base && row.result_device_id
      ? {
          sha: row.result_sha,
          base: row.result_base,
          deviceId: row.result_device_id,
          device: row.result_device ?? "",
        }
      : null,
  unresolved: parseList(row?.unresolved ?? null),
  apply: request ? { deviceId: request.device_id, device: request.device, at: request.requested_at } : null,
  updatedAt: Math.max(row?.updated_at ?? 0, request?.requested_at ?? 0),
});

const readPrepRow = (db: OwnerDbReader, version: string) =>
  db.one<PrepRow>("SELECT * FROM app_source_update_prep WHERE version = ?", version);

const liveRequests = (db: OwnerDbReader, now: number) =>
  db.all<RequestRow>(
    "SELECT * FROM app_source_update_request WHERE requested_at > ? ORDER BY requested_at",
    now - UPDATE_REQUEST_TTL_MS,
  );

const liveRequestFor = (db: OwnerDbReader, now: number, version: string) =>
  db.one<RequestRow>(
    "SELECT * FROM app_source_update_request WHERE version = ? AND requested_at > ?",
    version,
    now - UPDATE_REQUEST_TTL_MS,
  );

const updateFor = (db: OwnerDbReader, now: number, version: string) =>
  updateOf(version, readPrepRow(db, version), liveRequestFor(db, now, version));

const updateView = (db: OwnerDbReader, now: number) => {
  const prepared = db.all<PrepRow>("SELECT * FROM app_source_update_prep ORDER BY updated_at");
  const requests = liveRequests(db, now);
  const requestOfVersion = new Map(requests.map((row) => [row.version, row]));
  const updates = prepared.map((row) => updateOf(row.version, row, requestOfVersion.get(row.version) ?? null));
  for (const request of requests) {
    if (!prepared.some((row) => row.version === request.version)) updates.push(updateOf(request.version, null, request));
  }
  // Desktops from before per-version preparation read one row: the most recently touched version, as it was.
  const latest = updates.reduce<AppSourceUpdate | null>(
    (best, update) => (!best || update.updatedAt >= best.updatedAt ? update : best),
    null,
  );
  return { update: latest, updates, requests: requests.map(requestOf) };
};

// Preparation is per version, so a merge claim or result for one release never touches another's (or any Update
// request). Old versions' rows go once nobody has touched them for a while.
const prepRowFor = (ctx: OwnerContext, version: string): PrepRow => {
  ctx.db.run(
    "INSERT OR IGNORE INTO app_source_update_prep (version, updated_at) VALUES (?, ?)",
    version,
    ctx.now,
  );
  ctx.db.run(
    `DELETE FROM app_source_update_prep WHERE version != ? AND (updated_at <= ? OR version NOT IN
       (SELECT version FROM app_source_update_prep ORDER BY updated_at DESC LIMIT ?))`,
    version,
    ctx.now - PREP_KEEP_MS,
    PREP_KEEP,
  );
  return readPrepRow(ctx.db, version)!;
};

const updateResult = (ctx: OwnerContext, version: string) => ({ update: updateFor(ctx.db, ctx.now, version) });

const limitUpdates = (ctx: OwnerContext, name: string) =>
  enforceOwnerRateLimit(ctx.db, ctx.now, name, { count: 60, windowMs: 60_000 }, "Too many update requests. Please wait a moment.");

const claimUpdate = (ctx: OwnerContext, args: AppSourceCalls["appSource.claimUpdate"]["args"]) => {
  limitUpdates(ctx, "appSource.claimUpdate");
  const row = prepRowFor(ctx, args.version);
  const stale = ctx.now - (row.preparer_at ?? 0) >= UPDATE_PREPARER_STALE_MS;
  const held = row.preparer_device_id !== null && row.preparer_device_id !== args.deviceId && !stale;
  // A claim whose computer went quiet passes on, even after its model merge
  // gave up (its merge task never came back), so the next computer's task is
  // still the only one. What the model left unresolved is kept only for the
  // same starting point.
  if (row.result_sha === null && !held && (row.unresolved === null || stale)) {
    ctx.db.run(
      `UPDATE app_source_update_prep SET preparer_device_id = ?, preparer_device = ?, preparer_base = ?,
         preparer_at = ?, unresolved = CASE WHEN preparer_base = ? THEN unresolved ELSE NULL END,
         updated_at = ? WHERE version = ?`,
      args.deviceId,
      args.device,
      args.base,
      ctx.now,
      args.base,
      ctx.now,
      args.version,
    );
  }
  return updateResult(ctx, args.version);
};

const updatePrepared = (ctx: OwnerContext, args: AppSourceCalls["appSource.updatePrepared"]["args"]) => {
  limitUpdates(ctx, "appSource.updatePrepared");
  const row = prepRowFor(ctx, args.version);
  if (args.result) {
    // The one result is the claim holder's (or anyone's while no claim is live), so a computer whose claim passed on
    // can't record over, or publish against, the merge of the computer that took it. Recording it again is harmless.
    const open =
      row.preparer_device_id === null ||
      row.preparer_device_id === args.deviceId ||
      ctx.now - (row.preparer_at ?? 0) >= UPDATE_PREPARER_STALE_MS;
    if ((row.result_sha === null && open) || row.result_device_id === args.deviceId) {
      ctx.db.run(
        `UPDATE app_source_update_prep SET result_sha = ?, result_base = ?, result_device_id = ?,
           result_device = ?, unresolved = NULL, updated_at = ? WHERE version = ?`,
        args.result,
        args.base,
        args.deviceId,
        args.device,
        ctx.now,
        args.version,
      );
    }
  } else if (row.result_sha === null && row.preparer_device_id === args.deviceId) {
    // Its model merge gave up, so nobody is merging any more: the claim passes on at once, as a quiet computer's does,
    // and the next computer to start a merge task takes it (keeping what was unresolved, at the same starting point)
    // instead of waiting on this one, which may itself be waiting on that computer's update.
    ctx.db.run(
      // preparer_at 0: no live claim (as a missing one reads), however the computers' clocks differ.
      "UPDATE app_source_update_prep SET unresolved = ?, preparer_at = 0, updated_at = ? WHERE version = ?",
      JSON.stringify(args.unresolved ?? []),
      ctx.now,
      args.version,
    );
  }
  return updateResult(ctx, args.version);
};

const applyUpdate = (ctx: OwnerContext, args: AppSourceCalls["appSource.applyUpdate"]["args"]) => {
  limitUpdates(ctx, "appSource.applyUpdate");
  // Strictly increasing per version, so pressing it again is a new delivery every computer acts on once.
  const last = ctx.db.one<{ requested_at: number }>(
    "SELECT requested_at FROM app_source_update_request WHERE version = ?",
    args.version,
  );
  const at = Math.max(ctx.now, (last?.requested_at ?? 0) + 1);
  ctx.db.run(
    `INSERT INTO app_source_update_request (version, device_id, device, requested_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (version) DO UPDATE SET device_id = excluded.device_id, device = excluded.device,
       requested_at = excluded.requested_at`,
    args.version,
    args.deviceId,
    args.device,
    at,
  );
  ctx.db.run(
    `DELETE FROM app_source_update_request WHERE requested_at <= ? OR version NOT IN
       (SELECT version FROM app_source_update_request ORDER BY requested_at DESC LIMIT ?)`,
    ctx.now - UPDATE_REQUEST_TTL_MS,
    REQUESTS_KEEP,
  );
  return updateResult(ctx, args.version);
};

const readAutoUpdate = (db: OwnerDbReader): boolean | null => {
  const row = db.one<{ auto_update: number }>("SELECT auto_update FROM app_source_settings WHERE id = 1");
  return row ? row.auto_update !== 0 : null;
};

const setAutoUpdate = (ctx: OwnerContext, args: AppSourceCalls["appSource.setAutoUpdate"]["args"]) => {
  limitUpdates(ctx, "appSource.setAutoUpdate");
  ctx.db.run(
    `INSERT INTO app_source_settings (id, auto_update, updated_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET auto_update = excluded.auto_update, updated_at = excluded.updated_at`,
    args.on ? 1 : 0,
    ctx.now,
  );
  return { autoUpdate: args.on };
};

const COMMIT_SHA = { pattern: /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/ };
const deviceArgs = {
  deviceId: string({ min: 1, max: 256 }),
  device: string({ max: 256 }),
};
const applyUpdateArgs = object({
  version: string(COMMIT_SHA),
  ...deviceArgs,
  targets: optional(nullable(array(string({ min: 1, max: 256 }), { max: 64 }))),
});

export const appSourceDomain = {
  name: "app-source",
  migrations: [
    APP_SOURCE_MIGRATION,
    APP_SOURCE_WEB_RENDERER_MIGRATION,
    APP_SOURCE_FORK_PUSH_MIGRATION,
    APP_SOURCE_UPDATE_MIGRATION,
    APP_SOURCE_ACCOUNT_WIDE_MIGRATION,
    APP_SOURCE_UPDATE_DELIVERY_MIGRATION,
  ],
  internal: {
    "appSource.webRendererFork": (ctx: OwnerContext) => ({ forkName: forkNameOf(ctx.db) }),
    "appSource.recordWebRenderer": recordWebRenderer,
  },
  purge: async (ctx: OwnerContext) => {
    // The fork's name follows from the owner, so a fork whose row never landed is found (and deleted) too.
    const fork = forkNameOf(ctx.db) ?? (await forkName(ctx.ownerId));
    ctx.db.run("DELETE FROM web_renderer");
    ctx.db.run("DELETE FROM app_source_fork_push");
    ctx.db.run("DELETE FROM app_source_update_prep");
    ctx.db.run("DELETE FROM app_source_update_request");
    ctx.db.run("DELETE FROM app_source_settings");
    const bucket = ctx.env.APP_BUILDS;
    const listing = await bucket.list({ prefix: webRendererPrefix(fork), limit: 1000 });
    if (listing.objects.length > 0) await bucket.delete(listing.objects.map((entry) => entry.key));
    if (listing.truncated) return { pending: true };
    try {
      await ctx.env.ARTIFACTS.delete(fork);
    } catch (error) {
      if (artifactsCode(error) !== "NOT_FOUND") throw error;
    }
    ctx.db.run("DELETE FROM app_source_fork");
    return { pending: false };
  },
  calls: {
    "appSource.webRenderer": {
      scope: "owner",
      parse: empty(),
      handler: (ctx: OwnerContext) => webRenderer(ctx),
    },
    "appSource.access": {
      scope: "owner",
      parse: empty(),
      handler: (ctx: OwnerContext) => access(ctx),
    },
    "appSource.remotes": {
      scope: "owner",
      parse: empty(),
      handler: (ctx: OwnerContext) => remotes(ctx),
    },
    "appSource.forkPushed": {
      scope: "owner",
      parse: object({ tip: string({ pattern: TREE_SHA_PATTERN }) }),
      handler: (ctx: OwnerContext, args: AppSourceCalls["appSource.forkPushed"]["args"]) => forkPushed(ctx, args),
    },
    "appSource.claimUpdate": {
      scope: "owner",
      parse: object({ version: string(COMMIT_SHA), ...deviceArgs, base: string(COMMIT_SHA) }),
      handler: (ctx: OwnerContext, args: AppSourceCalls["appSource.claimUpdate"]["args"]) => claimUpdate(ctx, args),
    },
    "appSource.updatePrepared": {
      scope: "owner",
      parse: object({
        version: string(COMMIT_SHA),
        ...deviceArgs,
        base: string(COMMIT_SHA),
        result: nullable(string(COMMIT_SHA)),
        unresolved: optional(array(string({ max: 1_024 }), { max: 200 })),
      }),
      handler: (ctx: OwnerContext, args: AppSourceCalls["appSource.updatePrepared"]["args"]) => updatePrepared(ctx, args),
    },
    "appSource.applyUpdate": {
      scope: "owner",
      // Desktops from before one-account-one-Stella still send the computers they chose: every computer takes it.
      parse: (args: unknown): AppSourceCalls["appSource.applyUpdate"]["args"] => {
        const { targets: _anyComputers, ...rest } = applyUpdateArgs(args);
        return rest;
      },
      handler: (ctx: OwnerContext, args: AppSourceCalls["appSource.applyUpdate"]["args"]) => applyUpdate(ctx, args),
    },
    "appSource.setAutoUpdate": {
      scope: "owner",
      parse: object({ on: boolean() }),
      handler: (ctx: OwnerContext, args: AppSourceCalls["appSource.setAutoUpdate"]["args"]) => setAutoUpdate(ctx, args),
    },
  },
  views: {
    "appSource.fork": {
      parse: empty(),
      read: (ctx) => forkPush(ctx.db),
    },
    "appSource.update": {
      parse: empty(),
      read: (ctx) => ({ ...updateView(ctx.db, ctx.now), autoUpdate: readAutoUpdate(ctx.db) }),
    },
  },
} satisfies OwnerDomain;
