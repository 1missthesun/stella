// The owner's cloud Claude logins, kept in the owner's store (OwnerGate) and
// renewed only here.
//
// Anthropic rotates a Claude login's refresh token on every renewal and
// refuses the old one, so exactly one place may ever spend it. Containers get
// an access token (see executor-cloud claude-cloud-login.ts) and never a
// refresh token. Every renewal, sign-in and sign-out of one owner runs one at
// a time through `serialized`, and the renewed login is written to the
// store's SQL before anything is answered: a Durable Object's output gate
// holds every reply until that write is durable.
//
// Older cloud-builder versions keep these logins as an archive in R2 and
// restore it into containers. The store takes that archive over the first
// time it needs a login, and writes it back after every change, so a
// rollback finds the current logins; a change an older version made there
// meanwhile is taken back only when it is the newer login (`adoptable`).

import {
  CLOUD_CLAUDE_LOGIN_BACKUP_PREFIX,
  isCloudClaudeAccountKey,
} from "@stella/contracts/cloud-native-state";
import type { OwnerDb, OwnerDbReader } from "@stella/owner-store/core";
import {
  readClaudeLoginArchive,
  writeClaudeLoginArchive,
  type ClaudeLoginFiles,
} from "./claude-login-archive.js";
import type { CloudClaudeToken, CloudClaudeTokenAnswer } from "@stella/executor-cloud/claude-token-protocol";

export const CLAUDE_OAUTH_TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
const CLAUDE_OAUTH_REVOKE_URL = "https://platform.claude.com/v1/oauth/token/revoke";
const CLAUDE_CODE_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const CLAUDE_CODE_SCOPES = ["user:inference", "user:profile", "user:sessions:claude_code"];

/** A turn starts only with a token that lasts this long (executor CLOUD_CLAUDE_TOKEN_MIN_VALID_MS). */
const MIN_VALID_MS = 15 * 60_000;
/** A token this close to its end is never handed out. */
const USABLE_MS = 60_000;
/** A token Anthropic turned down is renewed at most this often per login. */
const FORCED_REFRESH_EVERY_MS = 60_000;
/** How often the R2 archive is looked at for a change an older version made. */
const FOREIGN_CHECK_EVERY_MS = 60_000;
const REFRESH_TIMEOUT_MS = 30_000;

export const CLAUDE_CLOUD_CREDENTIAL_TABLES = [
  `CREATE TABLE engine_claude_cloud_logins (
    key TEXT PRIMARY KEY,
    credentials TEXT NOT NULL,
    config TEXT,
    version INTEGER NOT NULL,
    ended TEXT,
    refused_refresh TEXT,
    refreshed_at INTEGER,
    synced_refresh TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE engine_claude_cloud_store (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    imported_at INTEGER,
    r2_etag TEXT
  )`,
];

export type ClaudeCloudStoreContext = {
  ownerId: string;
  db: OwnerDb;
  env: Cloudflare.Env;
};

type LoginRow = {
  key: string;
  credentials: string;
  config: string | null;
  version: number;
  ended: string | null;
  refused_refresh: string | null;
  refreshed_at: number | null;
  synced_refresh: string | null;
  updated_at: number;
};

type Oauth = {
  accessToken?: unknown;
  refreshToken?: unknown;
  expiresAt?: unknown;
  refreshTokenExpiresAt?: unknown;
  scopes?: unknown;
  subscriptionType?: unknown;
  rateLimitTier?: unknown;
  clientId?: unknown;
  loginEnded?: unknown;
};

type Login = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  refreshTokenExpiresAt?: number;
  scopes: string[];
  subscriptionType?: string;
  rateLimitTier?: string;
  clientId?: string;
  ended: boolean;
};

const LOGIN_COLUMNS =
  "key, credentials, config, version, ended, refused_refresh, refreshed_at, synced_refresh, updated_at";

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

const credentialsObject = (credentials: string): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(credentials) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const oauthOf = (credentials: string): Oauth => {
  const oauth = credentialsObject(credentials).claudeAiOauth;
  return oauth && typeof oauth === "object" && !Array.isArray(oauth) ? (oauth as Oauth) : {};
};

export const loginOf = (credentials: string, now = Date.now()): Login => {
  const oauth = oauthOf(credentials);
  const refreshToken = str(oauth.refreshToken) ?? "";
  const accessToken = str(oauth.accessToken) ?? "";
  const expiresAt = num(oauth.expiresAt) ?? 0;
  const refreshTokenExpiresAt = num(oauth.refreshTokenExpiresAt);
  const scopes = Array.isArray(oauth.scopes)
    ? oauth.scopes.filter((scope): scope is string => typeof scope === "string")
    : [];
  return {
    accessToken,
    refreshToken,
    expiresAt,
    ...(refreshTokenExpiresAt ? { refreshTokenExpiresAt } : {}),
    scopes,
    ...(str(oauth.subscriptionType) ? { subscriptionType: str(oauth.subscriptionType)! } : {}),
    ...(str(oauth.rateLimitTier) ? { rateLimitTier: str(oauth.rateLimitTier)! } : {}),
    ...(str(oauth.clientId) ? { clientId: str(oauth.clientId)! } : {}),
    ended:
      oauth.loginEnded !== undefined && oauth.loginEnded !== null
        ? true
        : refreshToken
          ? refreshTokenExpiresAt !== undefined && refreshTokenExpiresAt <= now
          : !accessToken || expiresAt <= now,
  };
};

const withOauth = (credentials: string, update: Record<string, unknown>): string => {
  const whole = credentialsObject(credentials);
  const oauth = oauthOf(credentials);
  const next: Record<string, unknown> = { ...oauth, ...update };
  for (const [name, value] of Object.entries(next)) if (value === undefined) delete next[name];
  return JSON.stringify({ ...whole, claudeAiOauth: next });
};

const sha256 = async (value: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

export const claudeCloudAccountKey = async (email: string): Promise<string> =>
  await sha256(email.trim().toLowerCase());

const refreshHash = async (login: Login): Promise<string | null> =>
  login.refreshToken ? await sha256(login.refreshToken) : null;

const log = (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) =>
  console[level === "info" ? "log" : level](JSON.stringify({ level, event, ...fields }));

// ---------------------------------------------------------------------------
// One owner's changes, one at a time (this Durable Object's isolate).

const chains = new Map<string, Promise<unknown>>();

const serialized = <T>(ownerId: string, run: () => Promise<T>): Promise<T> => {
  const previous = chains.get(ownerId) ?? Promise.resolve();
  const next = previous.then(run, run);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  chains.set(ownerId, tail);
  void tail.then(() => {
    if (chains.get(ownerId) === tail) chains.delete(ownerId);
  });
  return next;
};

const lastForcedRefresh = new Map<string, number>();
const lastForeignCheck = new Map<string, number>();

// ---------------------------------------------------------------------------
// SQL

const readRow = (db: OwnerDbReader, key: string): LoginRow | null =>
  db.one<LoginRow>(`SELECT ${LOGIN_COLUMNS} FROM engine_claude_cloud_logins WHERE key = ?`, key);

const readRows = (db: OwnerDbReader): LoginRow[] =>
  db.all<LoginRow>(`SELECT ${LOGIN_COLUMNS} FROM engine_claude_cloud_logins ORDER BY key`);

type StoreMeta = { imported_at: number | null; r2_etag: string | null };

const readMeta = (db: OwnerDbReader): StoreMeta =>
  db.one<StoreMeta>("SELECT imported_at, r2_etag FROM engine_claude_cloud_store WHERE id = 1") ?? {
    imported_at: null,
    r2_etag: null,
  };

const writeMeta = (db: OwnerDb, meta: StoreMeta): void => {
  db.run(
    `INSERT INTO engine_claude_cloud_store (id, imported_at, r2_etag) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET imported_at = excluded.imported_at, r2_etag = excluded.r2_etag`,
    meta.imported_at,
    meta.r2_etag,
  );
};

// ---------------------------------------------------------------------------
// The R2 archive older versions use.

const bucketOf = (env: Cloudflare.Env): R2Bucket | undefined =>
  (env as unknown as { BACKUP_BUCKET?: R2Bucket }).BACKUP_BUCKET;

export const claudeLoginArchiveKey = async (ownerId: string): Promise<string> =>
  `${CLOUD_CLAUDE_LOGIN_BACKUP_PREFIX}/${await sha256(`owner:${ownerId}`)}.tgz`;

const readArchive = async (
  ctx: ClaudeCloudStoreContext,
): Promise<{ etag: string | null; logins: Map<string, ClaudeLoginFiles> }> => {
  const bucket = bucketOf(ctx.env);
  if (!bucket) return { etag: null, logins: new Map() };
  const object = await bucket.get(await claudeLoginArchiveKey(ctx.ownerId));
  if (!object) return { etag: null, logins: new Map() };
  return { etag: object.etag, logins: await readClaudeLoginArchive(object.body) };
};

/** Writes every login to the archive and notes what it now holds. */
const mirror = async (ctx: ClaudeCloudStoreContext): Promise<void> => {
  const bucket = bucketOf(ctx.env);
  // Before the archive was read, writing it would drop the logins only it holds.
  if (!bucket || readMeta(ctx.db).imported_at === null) return;
  const rows = readRows(ctx.db);
  try {
    const key = await claudeLoginArchiveKey(ctx.ownerId);
    if (rows.length === 0) {
      await bucket.delete(key);
      writeMeta(ctx.db, { ...readMeta(ctx.db), r2_etag: null });
      return;
    }
    const archive = await writeClaudeLoginArchive(
      new Map(
        rows.map((row) => [
          row.key,
          { credentials: row.credentials, ...(row.config ? { config: row.config } : {}) },
        ]),
      ),
    );
    const hashes = await Promise.all(rows.map(async (row) => refreshHash(loginOf(row.credentials))));
    const stored = await bucket.put(key, archive, {
      httpMetadata: { contentType: "application/gzip" },
    });
    rows.forEach((row, index) => {
      ctx.db.run(
        "UPDATE engine_claude_cloud_logins SET synced_refresh = ? WHERE key = ? AND version = ?",
        hashes[index] ?? null,
        row.key,
        row.version,
      );
    });
    writeMeta(ctx.db, { ...readMeta(ctx.db), r2_etag: stored?.etag ?? null });
  } catch (error) {
    log("error", "claude_cloud_login_mirror_failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
};

/**
 * Whether a login found elsewhere (the archive after an older version wrote
 * it, or a container an older version left a login in) replaces ours: only a
 * live one that renewed later than ours, while ours hasn't renewed since the
 * archive last matched it. Ranked by when its access token ends, never by
 * when its refresh token does: Anthropic counts that from each renewal, so a
 * fresher login can carry an earlier one.
 */
const adoptable = async (row: LoginRow, candidate: Login): Promise<boolean> => {
  if (!candidate.refreshToken || candidate.ended) return false;
  const theirs = await sha256(candidate.refreshToken);
  if (row.ended !== null) return theirs !== row.refused_refresh;
  const ours = loginOf(row.credentials);
  if (!ours.refreshToken || ours.refreshToken === candidate.refreshToken) return false;
  if (row.synced_refresh !== (await sha256(ours.refreshToken))) return false;
  return candidate.expiresAt > ours.expiresAt;
};

const adopt = (
  ctx: ClaudeCloudStoreContext,
  row: LoginRow,
  files: ClaudeLoginFiles,
  now: number,
  syncedRefresh: string | null,
): void => {
  ctx.db.run(
    `UPDATE engine_claude_cloud_logins SET credentials = ?, config = COALESCE(?, config), version = version + 1,
       ended = NULL, refused_refresh = NULL, synced_refresh = ?, updated_at = ? WHERE key = ? AND version = ?`,
    files.credentials,
    files.config ?? null,
    syncedRefresh,
    now,
    row.key,
    row.version,
  );
};

/** Takes the archive over, once per owner. */
const ensureImported = async (ctx: ClaudeCloudStoreContext): Promise<void> => {
  if (readMeta(ctx.db).imported_at !== null) return;
  const archive = await readArchive(ctx);
  const now = Date.now();
  let imported = 0;
  for (const [key, files] of archive.logins) {
    if (readRow(ctx.db, key)) continue;
    const login = loginOf(files.credentials, now);
    if (!login.refreshToken && !login.accessToken) continue;
    ctx.db.run(
      `INSERT INTO engine_claude_cloud_logins (${LOGIN_COLUMNS}) VALUES (?, ?, ?, 1, ?, NULL, NULL, ?, ?)`,
      key,
      files.credentials,
      files.config ?? null,
      login.ended ? "imported_ended" : null,
      await refreshHash(login),
      now,
    );
    imported += 1;
  }
  writeMeta(ctx.db, { imported_at: now, r2_etag: archive.etag });
  log("info", "claude_cloud_logins_imported", { logins: imported, archive: archive.etag !== null });
};

/** A change an older version made to the archive since this store last wrote it. */
const checkForeign = async (ctx: ClaudeCloudStoreContext, now: number): Promise<void> => {
  if (now - (lastForeignCheck.get(ctx.ownerId) ?? 0) < FOREIGN_CHECK_EVERY_MS) return;
  lastForeignCheck.set(ctx.ownerId, now);
  const bucket = bucketOf(ctx.env);
  if (!bucket) return;
  const head = await bucket.head(await claudeLoginArchiveKey(ctx.ownerId));
  const meta = readMeta(ctx.db);
  if ((head?.etag ?? null) === meta.r2_etag) return;
  if (!head) {
    // Only this store deletes the archive; one gone missing is written again.
    if (readRows(ctx.db).length > 0) await mirror(ctx);
    return;
  }
  const archive = await readArchive(ctx);
  let adopted = 0;
  for (const [key, files] of archive.logins) {
    const candidate = loginOf(files.credentials, now);
    const row = readRow(ctx.db, key);
    if (!row) {
      if (candidate.ended || !candidate.refreshToken) continue;
      ctx.db.run(
        `INSERT INTO engine_claude_cloud_logins (${LOGIN_COLUMNS}) VALUES (?, ?, ?, 1, NULL, NULL, NULL, ?, ?)`,
        key,
        files.credentials,
        files.config ?? null,
        await refreshHash(candidate),
        now,
      );
      adopted += 1;
      continue;
    }
    if (await adoptable(row, candidate)) {
      adopt(ctx, row, files, now, await refreshHash(candidate));
      adopted += 1;
    }
  }
  log("info", "claude_cloud_login_archive_changed", { adopted });
  await mirror(ctx);
};

// ---------------------------------------------------------------------------
// Renewal

type RefreshResult =
  | { kind: "renewed"; credentials: string }
  | { kind: "refused"; description: string }
  | { kind: "failed"; message: string };

const refreshLogin = async (credentials: string, login: Login, now: number): Promise<RefreshResult> => {
  let response: Response;
  try {
    response = await fetch(CLAUDE_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: login.refreshToken,
        client_id: login.clientId ?? CLAUDE_CODE_CLIENT_ID,
        scope: (login.scopes.length > 0 ? login.scopes : CLAUDE_CODE_SCOPES).join(" "),
      }),
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
  } catch (error) {
    return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    // Claude Code's own test for a refresh token Anthropic won't take again.
    const error = body?.error;
    const code =
      typeof error === "string"
        ? error
        : error && typeof error === "object"
          ? str((error as { type?: unknown }).type)
          : undefined;
    const description =
      str(body?.error_description) ??
      (error && typeof error === "object" ? str((error as { message?: unknown }).message) : undefined) ??
      "";
    if (
      (response.status === 400 || response.status === 401) &&
      code === "invalid_grant" &&
      description !== "account_on_hold"
    ) {
      return { kind: "refused", description: description.slice(0, 200) };
    }
    return {
      kind: "failed",
      message: `Anthropic answered ${response.status}${code ? ` ${code}` : ""}${description ? `: ${description.slice(0, 200)}` : ""}`,
    };
  }
  const accessToken = str(body?.access_token);
  const expiresIn = num(body?.expires_in);
  if (!accessToken || !expiresIn) return { kind: "failed", message: "Anthropic's answer had no access token." };
  const refreshToken = str(body?.refresh_token) ?? login.refreshToken;
  const refreshExpiresIn = num(body?.refresh_token_expires_in);
  const scope = str(body?.scope);
  return {
    kind: "renewed",
    credentials: withOauth(credentials, {
      accessToken,
      refreshToken,
      expiresAt: now + expiresIn * 1000,
      ...(refreshExpiresIn ? { refreshTokenExpiresAt: now + refreshExpiresIn * 1000 } : {}),
      ...(scope ? { scopes: scope.split(" ").filter(Boolean) } : {}),
      loginEnded: undefined,
    }),
  };
};

const tokenOf = (login: Login): CloudClaudeToken => ({
  accessToken: login.accessToken,
  expiresAt: login.expiresAt,
  ...(login.subscriptionType ? { subscriptionType: login.subscriptionType } : {}),
  ...(login.rateLimitTier ? { rateLimitTier: login.rateLimitTier } : {}),
});

const ENDED_MESSAGE = "Anthropic ended this Claude sign-in.";
const MISSING_MESSAGE = "This Claude account isn't signed in to your cloud.";

const answerFromRow = (
  row: LoginRow | null,
  now: number,
  minValidMs: number,
): CloudClaudeTokenAnswer | null => {
  if (!row) return { ok: false, reason: "missing", message: MISSING_MESSAGE };
  if (row.ended !== null) return { ok: false, reason: "ended", message: ENDED_MESSAGE };
  const login = loginOf(row.credentials, now);
  if (login.ended && !login.refreshToken) return { ok: false, reason: "ended", message: ENDED_MESSAGE };
  return login.accessToken && login.expiresAt - now >= minValidMs ? { ok: true, token: tokenOf(login) } : null;
};

const markEnded = (ctx: ClaudeCloudStoreContext, row: LoginRow, refusedHash: string | null, now: number) => {
  const login = loginOf(row.credentials, now);
  const timeLimit = login.refreshTokenExpiresAt !== undefined && login.refreshTokenExpiresAt <= now;
  // What Claude Code itself leaves after Anthropic refuses the refresh token.
  ctx.db.run(
    `UPDATE engine_claude_cloud_logins SET credentials = ?, version = version + 1, ended = 'refused',
       refused_refresh = ?, updated_at = ? WHERE key = ? AND version = ? AND ended IS NULL`,
    withOauth(row.credentials, {
      accessToken: "",
      refreshToken: "",
      expiresAt: 0,
      ...(timeLimit ? { loginEnded: "time_limit" } : {}),
    }),
    refusedHash,
    now,
    row.key,
    row.version,
  );
};

export type ClaudeTokenRequest = { key: string; held?: string; refused?: boolean };

/**
 * An access token for `key` that lasts at least MIN_VALID_MS, renewing the
 * login first when it doesn't; `refused` with the stored token as `held`
 * renews it even when it looks unexpired.
 */
export const claudeCloudToken = async (
  ctx: ClaudeCloudStoreContext,
  request: ClaudeTokenRequest,
): Promise<CloudClaudeTokenAnswer> => {
  const now = Date.now();
  const imported = readMeta(ctx.db).imported_at !== null;
  const foreignDue = now - (lastForeignCheck.get(ctx.ownerId) ?? 0) >= FOREIGN_CHECK_EVERY_MS;
  if (imported && !foreignDue) {
    const quick = answerFromRow(readRow(ctx.db, request.key), now, MIN_VALID_MS);
    if (quick && !(quick.ok && request.refused && request.held === quick.token.accessToken)) return quick;
  }
  return await serialized(ctx.ownerId, async () => {
    try {
      await ensureImported(ctx);
      await checkForeign(ctx, Date.now());
    } catch (error) {
      log("warn", "claude_cloud_login_archive_unreadable", {
        message: error instanceof Error ? error.message : String(error),
      });
      if (readMeta(ctx.db).imported_at === null) {
        return {
          ok: false,
          reason: "unavailable",
          message: "Stella couldn't read your cloud's Claude sign-ins just now.",
        } satisfies CloudClaudeTokenAnswer;
      }
    }
    const at = Date.now();
    const row = readRow(ctx.db, request.key);
    const stored = answerFromRow(row, at, MIN_VALID_MS);
    const forced = Boolean(request.refused && stored?.ok && request.held === stored.token.accessToken);
    if (stored && !forced) return stored;
    if (!row) return { ok: false, reason: "missing", message: MISSING_MESSAGE };
    const lockKey = `${ctx.ownerId}\0${row.key}`;
    if (forced) {
      if (at - (lastForcedRefresh.get(lockKey) ?? 0) < FORCED_REFRESH_EVERY_MS) {
        return {
          ok: false,
          reason: "unavailable",
          message: "Claude turned down a sign-in Stella renewed moments ago.",
        } satisfies CloudClaudeTokenAnswer;
      }
      lastForcedRefresh.set(lockKey, at);
    }
    const login = loginOf(row.credentials, at);
    if (!login.refreshToken) {
      // An access-token-only login (no way to renew it): use it while it lasts.
      return answerFromRow(row, at, USABLE_MS) ?? { ok: false, reason: "ended", message: ENDED_MESSAGE };
    }
    const result = await refreshLogin(row.credentials, login, at);
    const done = Date.now();
    const current = readRow(ctx.db, row.key);
    if (!current || current.version !== row.version) {
      // Signed out or signed in again while Anthropic answered: that login wins.
      log("warn", "claude_cloud_token_refresh_superseded", { key: row.key.slice(0, 8) });
      return answerFromRow(current, done, USABLE_MS) ?? {
        ok: false,
        reason: "unavailable",
        message: "Stella couldn't renew this Claude sign-in just now.",
      };
    }
    if (result.kind === "renewed") {
      ctx.db.run(
        `UPDATE engine_claude_cloud_logins SET credentials = ?, version = version + 1, refreshed_at = ?,
           updated_at = ? WHERE key = ? AND version = ?`,
        result.credentials,
        done,
        done,
        row.key,
        row.version,
      );
      const renewed = loginOf(result.credentials, done);
      log("info", "claude_cloud_token_refreshed", {
        key: row.key.slice(0, 8),
        forced,
        expiresInMs: renewed.expiresAt - done,
        refreshMs: done - at,
      });
      await mirror(ctx);
      return { ok: true, token: tokenOf(renewed) };
    }
    if (result.kind === "refused") {
      markEnded(ctx, row, await refreshHash(login), done);
      log("warn", "claude_cloud_login_ended", { key: row.key.slice(0, 8), description: result.description });
      await mirror(ctx);
      return { ok: false, reason: "ended", message: ENDED_MESSAGE };
    }
    log("warn", "claude_cloud_token_refresh_failed", { key: row.key.slice(0, 8), message: result.message });
    const usable = answerFromRow(row, done, USABLE_MS);
    if (usable?.ok && !forced) return usable;
    return {
      ok: false,
      reason: "unavailable",
      message: `Anthropic's sign-in service didn't renew it (${result.message.slice(0, 200)}).`,
    };
  });
};

/** A test account's token (dev test accounts only): never stored, never renewed. */
export const fixedClaudeToken = (accessToken: string): CloudClaudeToken => ({
  accessToken,
  expiresAt: 4_102_444_800_000,
});

// ---------------------------------------------------------------------------
// Sign-in, sign-out, logins left behind by older versions.

/** Stores a login `claude auth login` just made: only this account's row changes. */
export const storeClaudeCloudSignIn = async (
  ctx: ClaudeCloudStoreContext,
  key: string,
  files: ClaudeLoginFiles,
): Promise<void> => {
  if (!isCloudClaudeAccountKey(key)) throw new Error("Invalid Claude account key.");
  await serialized(ctx.ownerId, async () => {
    await ensureImported(ctx);
    const now = Date.now();
    ctx.db.run(
      `INSERT INTO engine_claude_cloud_logins (${LOGIN_COLUMNS}) VALUES (?, ?, ?, 1, NULL, NULL, NULL, NULL, ?)
       ON CONFLICT (key) DO UPDATE SET credentials = excluded.credentials, config = excluded.config,
         version = version + 1, ended = NULL, refused_refresh = NULL, refreshed_at = NULL,
         synced_refresh = NULL, updated_at = excluded.updated_at`,
      key,
      files.credentials,
      files.config ?? null,
      now,
    );
    log("info", "claude_cloud_login_signed_in", { key: key.slice(0, 8) });
    await mirror(ctx);
  });
};

/** Removes one account's login and revokes it at Anthropic, as `claude auth logout` does. */
export const removeClaudeCloudLogin = async (ctx: ClaudeCloudStoreContext, key: string): Promise<void> => {
  await serialized(ctx.ownerId, async () => {
    await ensureImported(ctx);
    const row = readRow(ctx.db, key);
    if (!row) return;
    ctx.db.run("DELETE FROM engine_claude_cloud_logins WHERE key = ?", key);
    await mirror(ctx);
    const login = loginOf(row.credentials);
    if (login.refreshToken) {
      await fetch(CLAUDE_OAUTH_REVOKE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token: login.refreshToken,
          token_type_hint: "refresh_token",
          client_id: login.clientId ?? CLAUDE_CODE_CLIENT_ID,
        }),
        signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
      }).then(
        (response) => log("info", "claude_cloud_login_revoked", { key: key.slice(0, 8), status: response.status }),
        () => undefined,
      );
    }
  });
};

/**
 * Logins an older version left in a container: each replaces the stored one
 * only when it is the newer login (see `adoptable`). A login this store has
 * never seen is ignored: only a sign-in adds one.
 */
export const salvageClaudeCloudLogins = async (
  ctx: ClaudeCloudStoreContext,
  logins: ReadonlyArray<{ key: string; credentials: string }>,
): Promise<number> => {
  if (logins.length === 0) return 0;
  return await serialized(ctx.ownerId, async () => {
    await ensureImported(ctx).catch(() => undefined);
    let adopted = 0;
    const now = Date.now();
    for (const login of logins) {
      const row = readRow(ctx.db, login.key);
      if (!row || row.ended !== null) continue;
      const candidate = loginOf(login.credentials, now);
      if (await adoptable(row, candidate)) {
        adopt(ctx, row, { credentials: login.credentials }, now, null);
        adopted += 1;
      }
    }
    if (adopted > 0) {
      log("info", "claude_cloud_logins_salvaged", { adopted });
      await mirror(ctx);
    }
    return adopted;
  });
};

/** When each stored login ends (refresh token end) and whether it already did. */
export const claudeCloudLoginHealth = (
  db: OwnerDbReader,
): Map<string, { endsAt: number | null; ended: boolean }> => {
  const now = Date.now();
  return new Map(
    readRows(db).map((row) => {
      const login = loginOf(row.credentials, now);
      return [
        row.key,
        {
          endsAt: login.refreshTokenExpiresAt ?? null,
          ended: row.ended !== null || (login.ended && !login.refreshToken),
        },
      ];
    }),
  );
};

/** Dev test accounts only: what the store holds, without any token. */
export const inspectClaudeCloudLogins = async (ctx: ClaudeCloudStoreContext) => {
  await serialized(ctx.ownerId, async () => {
    await ensureImported(ctx).catch(() => undefined);
  });
  const meta = readMeta(ctx.db);
  return {
    importedAt: meta.imported_at,
    archiveEtag: meta.r2_etag,
    logins: await Promise.all(
      readRows(ctx.db).map(async (row) => {
        const login = loginOf(row.credentials);
        return {
          key: row.key,
          version: row.version,
          ended: row.ended,
          expiresAt: login.expiresAt,
          refreshTokenExpiresAt: login.refreshTokenExpiresAt ?? null,
          hasRefreshToken: Boolean(login.refreshToken),
          refreshSha8: login.refreshToken ? (await sha256(login.refreshToken)).slice(0, 8) : null,
          accessSha8: login.accessToken ? (await sha256(login.accessToken)).slice(0, 8) : null,
          syncedWithArchive: Boolean(login.refreshToken) && row.synced_refresh === (await refreshHash(login)),
          refreshedAt: row.refreshed_at,
          updatedAt: row.updated_at,
        };
      }),
    ),
  };
};

/** Dev test accounts only: pretends a stored access token ends sooner, to prove renewal. */
export const ageClaudeCloudLogin = async (
  ctx: ClaudeCloudStoreContext,
  key: string,
  expiresInMs: number,
): Promise<boolean> =>
  await serialized(ctx.ownerId, async () => {
    const row = readRow(ctx.db, key);
    if (!row || row.ended !== null) return false;
    ctx.db.run(
      "UPDATE engine_claude_cloud_logins SET credentials = ?, version = version + 1, updated_at = ? WHERE key = ? AND version = ?",
      withOauth(row.credentials, { expiresAt: Date.now() + expiresInMs }),
      Date.now(),
      key,
      row.version,
    );
    return true;
  });

/** Everything stored, for an owner's reset or deletion. */
export const purgeClaudeCloudLogins = async (ctx: ClaudeCloudStoreContext): Promise<void> => {
  await serialized(ctx.ownerId, async () => {
    ctx.db.run("DELETE FROM engine_claude_cloud_logins");
    ctx.db.run("DELETE FROM engine_claude_cloud_store");
    await bucketOf(ctx.env)?.delete(await claudeLoginArchiveKey(ctx.ownerId));
  });
};
