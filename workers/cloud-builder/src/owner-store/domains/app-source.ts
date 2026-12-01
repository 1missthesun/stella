import {
  UPDATE_PREPARER_STALE_MS,
  type AppSourceCalls,
  type AppSourceForkRemote,
  type AppSourceRemote,
  type AppSourceUpdate,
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

type UpdateRow = {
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
  apply_device_id: string | null;
  apply_device: string | null;
  apply_at: number | null;
  updated_at: number;
};

const parseList = (text: string | null): string[] | null => {
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null;
  } catch {
    return null;
  }
};

const updateOf = (row: UpdateRow | null): AppSourceUpdate | null =>
  row
    ? {
        version: row.version,
        preparer:
          row.preparer_device_id && row.preparer_base
            ? {
                deviceId: row.preparer_device_id,
                device: row.preparer_device ?? "",
                base: row.preparer_base,
                at: row.preparer_at ?? row.updated_at,
              }
            : null,
        result:
          row.result_sha && row.result_base && row.result_device_id
            ? {
                sha: row.result_sha,
                base: row.result_base,
                deviceId: row.result_device_id,
                device: row.result_device ?? "",
              }
            : null,
        unresolved: parseList(row.unresolved),
        apply:
          row.apply_at !== null && row.apply_device_id
            ? {
                deviceId: row.apply_device_id,
                device: row.apply_device ?? "",
                at: row.apply_at,
              }
            : null,
        updatedAt: row.updated_at,
      }
    : null;

const readUpdateRow = (db: OwnerDbReader) =>
  db.one<UpdateRow>("SELECT * FROM app_source_update WHERE id = 1");

const updateRowFor = (ctx: OwnerContext, version: string): UpdateRow => {
  const row = readUpdateRow(ctx.db);
  if (row?.version === version) return row;
  ctx.db.run(
    `INSERT INTO app_source_update (id, version, updated_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET version = excluded.version,
       preparer_device_id = NULL, preparer_device = NULL, preparer_base = NULL, preparer_at = NULL,
       result_sha = NULL, result_base = NULL, result_device_id = NULL, result_device = NULL,
       unresolved = NULL, apply_device_id = NULL, apply_device = NULL,
       apply_at = NULL, updated_at = excluded.updated_at`,
    version,
    ctx.now,
  );
  return readUpdateRow(ctx.db)!;
};

const updateResult = (ctx: OwnerContext) => ({ update: updateOf(readUpdateRow(ctx.db))! });

const limitUpdates = (ctx: OwnerContext, name: string) =>
  enforceOwnerRateLimit(ctx.db, ctx.now, name, { count: 60, windowMs: 60_000 }, "Too many update requests. Please wait a moment.");

const claimUpdate = (ctx: OwnerContext, args: AppSourceCalls["appSource.claimUpdate"]["args"]) => {
  limitUpdates(ctx, "appSource.claimUpdate");
  const row = updateRowFor(ctx, args.version);
  const stale = ctx.now - (row.preparer_at ?? 0) >= UPDATE_PREPARER_STALE_MS;
  const held = row.preparer_device_id !== null && row.preparer_device_id !== args.deviceId && !stale;
  // A claim whose computer went quiet passes on, even after its model merge
  // gave up (its merge task never came back), so the next computer's task is
  // still the only one. What the model left unresolved is kept only for the
  // same starting point.
  if (row.result_sha === null && !held && (row.unresolved === null || stale)) {
    ctx.db.run(
      `UPDATE app_source_update SET preparer_device_id = ?, preparer_device = ?, preparer_base = ?,
         preparer_at = ?, unresolved = CASE WHEN preparer_base = ? THEN unresolved ELSE NULL END,
         updated_at = ? WHERE id = 1`,
      args.deviceId,
      args.device,
      args.base,
      ctx.now,
      args.base,
      ctx.now,
    );
  }
  return updateResult(ctx);
};

const updatePrepared = (ctx: OwnerContext, args: AppSourceCalls["appSource.updatePrepared"]["args"]) => {
  limitUpdates(ctx, "appSource.updatePrepared");
  const row = updateRowFor(ctx, args.version);
  if (args.result) {
    // The one result is the claim holder's (or anyone's while no claim is live), so a computer whose claim passed on
    // can't record over, or publish against, the merge of the computer that took it. Recording it again is harmless.
    const open =
      row.preparer_device_id === null ||
      row.preparer_device_id === args.deviceId ||
      ctx.now - (row.preparer_at ?? 0) >= UPDATE_PREPARER_STALE_MS;
    if ((row.result_sha === null && open) || row.result_device_id === args.deviceId) {
      ctx.db.run(
        `UPDATE app_source_update SET result_sha = ?, result_base = ?, result_device_id = ?,
           result_device = ?, unresolved = NULL, updated_at = ? WHERE id = 1`,
        args.result,
        args.base,
        args.deviceId,
        args.device,
        ctx.now,
      );
    }
  } else if (row.result_sha === null && row.preparer_device_id === args.deviceId) {
    // Its model merge gave up, so nobody is merging any more: the claim passes on at once, as a quiet computer's does,
    // and the next computer to start a merge task takes it (keeping what was unresolved, at the same starting point)
    // instead of waiting on this one, which may itself be waiting on that computer's update.
    ctx.db.run(
      // preparer_at 0: no live claim (as a missing one reads), however the computers' clocks differ.
      "UPDATE app_source_update SET unresolved = ?, preparer_at = 0, updated_at = ? WHERE id = 1",
      JSON.stringify(args.unresolved ?? []),
      ctx.now,
    );
  }
  return updateResult(ctx);
};

const applyUpdate = (ctx: OwnerContext, args: AppSourceCalls["appSource.applyUpdate"]["args"]) => {
  limitUpdates(ctx, "appSource.applyUpdate");
  updateRowFor(ctx, args.version);
  ctx.db.run(
    `UPDATE app_source_update SET apply_device_id = ?, apply_device = ?,
       apply_at = ?, updated_at = ? WHERE id = 1`,
    args.deviceId,
    args.device,
    ctx.now,
    ctx.now,
  );
  return updateResult(ctx);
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
    ctx.db.run("DELETE FROM app_source_update");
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
      read: (ctx) => ({ update: updateOf(readUpdateRow(ctx.db)), autoUpdate: readAutoUpdate(ctx.db) }),
    },
  },
} satisfies OwnerDomain;
