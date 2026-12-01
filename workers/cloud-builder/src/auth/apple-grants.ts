import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { decodeJwt, importPKCS8, SignJWT } from "jose";
import { betterAuthCipherKey, betterAuthKeys } from "../secret-rotation.js";
import { configured } from "./config.js";

// Sign in with Apple grants, revoked when their Stella account is erased (Apple TN3194).
// Apple revokes an app's authorization only through one of its tokens, sent by the same client
// it was issued to: the web Services ID (APPLE_CLIENT_ID) for the browser flow, or the iOS app's
// bundle id for the native sheet. Each grant keeps one refresh token, encrypted with the auth
// secret, in apple_grants (migration 0032), which outlives the user row so revocation can
// keep retrying after the rest of the account is gone.

const APPLE_ORIGIN = "https://appleid.apple.com";
const CLIENT_SECRET_TTL_SECONDS = 180 * 24 * 60 * 60;
const CLIENT_SECRET_REUSE_MS = 24 * 60 * 60_000;
const APPLE_TIMEOUT_MS = 15_000;
export const APPLE_GRANT_ATTEMPTS = 10;
const RETRY_BASE_MS = 60 * 60_000;
const RETRY_MAX_MS = 24 * 60 * 60_000;
const DEFAULT_BUNDLE_ID = "com.stella.mobile";

type AppleKey = { teamId: string; keyId: string; privateKey: string };

const log = (level: "info" | "error", event: string, fields: Record<string, unknown> = {}) =>
  (level === "error" ? console.error : console.log)(JSON.stringify({ event, ...fields }));

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 300);

const appleKey = (env: unknown): AppleKey | null => {
  const teamId = configured(env, "APPLE_TEAM_ID");
  const keyId = configured(env, "APPLE_KEY_ID");
  const privateKey = configured(env, "APPLE_PRIVATE_KEY");
  return teamId && keyId && privateKey ? { teamId, keyId, privateKey } : null;
};

/** The web Services ID: the client of every token the browser flow stores. */
export const appleServicesId = (env: unknown): string | undefined => configured(env, "APPLE_CLIENT_ID");

/** The iOS apps whose native Sign in with Apple this backend accepts (comma-separated). */
export const appleBundleIds = (env: unknown): string[] => {
  const ids = (configured(env, "APPLE_APP_BUNDLE_IDENTIFIER") ?? DEFAULT_BUNDLE_ID)
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.length > 0 ? ids : [DEFAULT_BUNDLE_ID];
};

// Signed strings, never promises: each request's Better Auth builds its own.
const clientSecrets = new Map<string, { signer: string; value: string; reuseUntilMs: number }>();

export const appleClientSecret = async (clientId: string, key: AppleKey): Promise<string> => {
  const signer = `${key.teamId}\n${key.keyId}\n${key.privateKey}`;
  const cached = clientSecrets.get(clientId);
  if (cached && cached.signer === signer && Date.now() < cached.reuseUntilMs) return cached.value;
  const signingKey = await importPKCS8(key.privateKey.replace(/\\n/g, "\n"), "ES256");
  const now = Math.floor(Date.now() / 1000);
  const value = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: key.keyId })
    .setIssuer(key.teamId)
    .setSubject(clientId)
    .setAudience(APPLE_ORIGIN)
    .setIssuedAt(now)
    .setExpirationTime(now + CLIENT_SECRET_TTL_SECONDS)
    .sign(signingKey);
  clientSecrets.set(clientId, { signer, value, reuseUntilMs: now * 1000 + CLIENT_SECRET_REUSE_MS });
  return value;
};

export const appleProvider = async (env: unknown) => {
  const clientId = appleServicesId(env);
  const key = appleKey(env);
  const bundleIds = appleBundleIds(env);
  let clientSecret = "";
  if (clientId && key) {
    // A key that doesn't load turns Apple off instead of failing every other sign-in.
    clientSecret = await appleClientSecret(clientId, key).catch((error: unknown) => {
      log("error", "apple_client_secret_failed", { message: messageOf(error) });
      return "";
    });
  }
  const enabled = Boolean(clientSecret);
  return {
    clientId: clientId ?? "",
    clientSecret,
    appBundleIdentifier: bundleIds[0]!,
    audience: bundleIds,
    enabled,
  };
};

const cipherKey = (env: unknown) => {
  const keys = betterAuthKeys(env);
  if (!keys) throw new Error("Missing required auth secret: BETTER_AUTH_SECRET");
  return betterAuthCipherKey(keys);
};

const d1 = (env: Cloudflare.Env): D1Database => {
  if (!env.DB) throw new Error("D1 is not bound.");
  return env.DB;
};

type Grant = { clientId: string; appleSub: string; refreshToken: string };

const saveGrant = async (env: Cloudflare.Env, userId: string, grant: Grant, now = Date.now()): Promise<void> => {
  const tokenEnc = await symmetricEncrypt({ key: cipherKey(env), data: grant.refreshToken });
  await d1(env)
    .prepare(
      `INSERT INTO apple_grants (user_id, client_id, apple_sub, token_enc, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, client_id, apple_sub) DO UPDATE SET
         token_enc = excluded.token_enc, updated_at = excluded.updated_at,
         attempts = 0, next_attempt_at = NULL, last_error = NULL`,
    )
    .bind(userId, grant.clientId, grant.appleSub, tokenEnc, now)
    .run();
};

/**
 * Moves the Apple tokens Better Auth stored on `account` rows (the browser flow) into
 * apple_grants, encrypted, and clears them there. Returns whether any Apple sign-in of this
 * user still has no grant to revoke, so the user must remove Stella from their Apple Account.
 */
export const collectAppleGrants = async (env: Cloudflare.Env, userId: string): Promise<{ manual: boolean }> => {
  const { results: accounts } = await d1(env)
    .prepare(`SELECT "id", "accountId", "refreshToken" FROM "account" WHERE "userId" = ? AND "providerId" = 'apple'`)
    .bind(userId)
    .all<{ id: string; accountId: string; refreshToken: string | null }>();
  const servicesId = appleServicesId(env);
  for (const account of accounts) {
    if (!account.refreshToken || !servicesId) continue;
    await saveGrant(env, userId, { clientId: servicesId, appleSub: account.accountId, refreshToken: account.refreshToken });
    await d1(env)
      .prepare(`UPDATE "account" SET "refreshToken" = NULL, "accessToken" = NULL WHERE "id" = ? AND "refreshToken" = ?`)
      .bind(account.id, account.refreshToken)
      .run();
  }
  if (accounts.length === 0) return { manual: false };
  const { results: grants } = await d1(env)
    .prepare("SELECT DISTINCT apple_sub FROM apple_grants WHERE user_id = ?")
    .bind(userId)
    .all<{ apple_sub: string }>();
  const covered = new Set(grants.map((grant) => grant.apple_sub));
  return { manual: accounts.some((account) => !covered.has(account.accountId)) };
};

type AppleError = { status: number; error: string };

const applePost = async (path: string, form: Record<string, string>): Promise<Response> =>
  fetch(`${APPLE_ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(APPLE_TIMEOUT_MS),
  });

const appleErrorOf = async (response: Response): Promise<AppleError> => {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return { status: response.status, error: typeof body?.error === "string" ? body.error : `http_${response.status}` };
};

/** Exchanges a native sign-in's authorization code for the grant's refresh token. */
const exchangeCode = async (env: Cloudflare.Env, clientId: string, code: string): Promise<Grant> => {
  const key = appleKey(env);
  if (!key) throw new APIError("SERVICE_UNAVAILABLE", { message: "Sign in with Apple isn't set up on this Stella." });
  const response = await applePost("/auth/token", {
    client_id: clientId,
    client_secret: await appleClientSecret(clientId, key),
    code,
    grant_type: "authorization_code",
  });
  if (!response.ok) {
    const failure = await appleErrorOf(response);
    log("error", "apple_code_exchange_failed", { clientId, status: failure.status, error: failure.error });
    throw new APIError("BAD_GATEWAY", { code: "apple_exchange_failed", message: `Apple refused the code (${failure.error}).` });
  }
  const body = (await response.json()) as { refresh_token?: unknown; id_token?: unknown };
  const sub = typeof body.id_token === "string" ? decodeJwt(body.id_token).sub : undefined;
  if (typeof body.refresh_token !== "string" || !sub) {
    throw new APIError("BAD_GATEWAY", { code: "apple_exchange_failed", message: "Apple returned no refresh token." });
  }
  return { clientId, appleSub: sub, refreshToken: body.refresh_token };
};

/**
 * The phone's native Sign in with Apple hands over its one-time authorization code right after
 * signing in; the code is only good for five minutes, so the refresh token it buys is kept now.
 */
export const appleGrantEndpoint = (env: Cloudflare.Env): BetterAuthPlugin => ({
  id: "stella-apple-grant",
  endpoints: {
    keepAppleGrant: createAuthEndpoint(
      "/apple/authorization-code",
      { method: "POST", use: [sessionMiddleware], requireHeaders: true },
      async (ctx) => {
        const body = (ctx.body ?? {}) as { code?: unknown; clientId?: unknown };
        const code = typeof body.code === "string" ? body.code.trim() : "";
        if (!code || code.length > 2048) throw new APIError("BAD_REQUEST", { message: "Missing authorization code." });
        const allowed = appleBundleIds(env);
        const clientId = typeof body.clientId === "string" && body.clientId ? body.clientId : allowed[0]!;
        if (!allowed.includes(clientId)) {
          throw new APIError("BAD_REQUEST", { code: "apple_client_unknown", message: "This app isn't set up for Sign in with Apple." });
        }
        const userId = ctx.context.session.user.id;
        const grant = await exchangeCode(env, clientId, code);
        const linked = await d1(env)
          .prepare(`SELECT 1 AS linked FROM "account" WHERE "userId" = ? AND "providerId" = 'apple' AND "accountId" = ?`)
          .bind(userId, grant.appleSub)
          .first<{ linked: number }>();
        if (!linked) {
          throw new APIError("FORBIDDEN", { code: "apple_account_mismatch", message: "That Apple ID isn't linked to this account." });
        }
        await saveGrant(env, userId, grant);
        log("info", "apple_grant_kept", { clientId });
        return ctx.json({ kept: true });
      },
    ),
  },
});

/** Copies the browser flow's Apple tokens into apple_grants as soon as Better Auth writes them. */
export const keepBrowserAppleGrant = async (
  env: Cloudflare.Env,
  account: { id?: unknown; userId?: unknown; providerId?: unknown; refreshToken?: unknown },
): Promise<void> => {
  if (account.providerId !== "apple" || typeof account.refreshToken !== "string" || !account.refreshToken) return;
  const userId =
    typeof account.userId === "string"
      ? account.userId
      : typeof account.id === "string"
        ? (await d1(env).prepare(`SELECT "userId" FROM "account" WHERE "id" = ?`).bind(account.id).first<{ userId: string }>())
            ?.userId
        : undefined;
  if (!userId) return;
  await collectAppleGrants(env, userId);
};

type RevokeOutcome = "revoked" | "gone" | "retry";

const revokeToken = async (env: Cloudflare.Env, grant: Grant): Promise<{ outcome: RevokeOutcome; error?: string }> => {
  const key = appleKey(env);
  if (!key) return { outcome: "retry", error: "Sign in with Apple isn't set up on this Stella." };
  const clientSecret = await appleClientSecret(grant.clientId, key);
  // Apple's revoke answers 200 even to a wrong client or a dead token, so the token is checked
  // first at the token endpoint, which tells those apart: invalid_grant means the grant has
  // already ended (revoked by the person, or by an earlier attempt), anything else is retried.
  const check = await applePost("/auth/token", {
    client_id: grant.clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: grant.refreshToken,
  });
  if (!check.ok) {
    const failure = await appleErrorOf(check);
    if (failure.status === 400 && failure.error === "invalid_grant") return { outcome: "gone", error: failure.error };
    return { outcome: "retry", error: `check ${failure.status} ${failure.error}` };
  }
  const response = await applePost("/auth/revoke", {
    client_id: grant.clientId,
    client_secret: clientSecret,
    token: grant.refreshToken,
    token_type_hint: "refresh_token",
  });
  if (response.ok) return { outcome: "revoked" };
  const failure = await appleErrorOf(response);
  return { outcome: "retry", error: `revoke ${failure.status} ${failure.error}` };
};

type GrantRow = {
  user_id: string;
  client_id: string;
  apple_sub: string;
  token_enc: string;
  attempts: number;
  next_attempt_at: number | null;
};

/**
 * Revokes this user's due grants. A failed revoke waits with backoff and is retried by later
 * sweeps; after APPLE_GRANT_ATTEMPTS the token is dropped and the user is pointed to Apple's own
 * settings. `pending` is true while any grant is still waiting.
 */
export const revokeAppleGrants = async (
  env: Cloudflare.Env,
  userId: string,
  now: number,
): Promise<{ pending: boolean; abandoned: boolean }> => {
  const { results } = await d1(env)
    .prepare("SELECT * FROM apple_grants WHERE user_id = ?")
    .bind(userId)
    .all<GrantRow>();
  let pending = false;
  let abandoned = false;
  for (const row of results) {
    if (row.next_attempt_at !== null && row.next_attempt_at > now) {
      pending = true;
      continue;
    }
    const where = ["user_id = ? AND client_id = ? AND apple_sub = ?", row.user_id, row.client_id, row.apple_sub] as const;
    let result: { outcome: RevokeOutcome; error?: string };
    try {
      const refreshToken = await symmetricDecrypt({ key: cipherKey(env), data: row.token_enc });
      result = await revokeToken(env, { clientId: row.client_id, appleSub: row.apple_sub, refreshToken });
    } catch (error) {
      result = { outcome: "retry", error: messageOf(error) };
    }
    if (result.outcome !== "retry") {
      await d1(env).prepare(`DELETE FROM apple_grants WHERE ${where[0]}`).bind(...where.slice(1)).run();
      log("info", "apple_grant_revoked", { clientId: row.client_id, outcome: result.outcome, detail: result.error ?? null });
      continue;
    }
    const attempts = row.attempts + 1;
    if (attempts >= APPLE_GRANT_ATTEMPTS) {
      await d1(env).prepare(`DELETE FROM apple_grants WHERE ${where[0]}`).bind(...where.slice(1)).run();
      log("error", "apple_grant_revoke_abandoned", { clientId: row.client_id, attempts, message: result.error });
      abandoned = true;
      continue;
    }
    const next = now + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 1));
    await d1(env)
      .prepare(`UPDATE apple_grants SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE ${where[0]}`)
      .bind(attempts, next, result.error ?? null, ...where.slice(1))
      .run();
    log("error", "apple_grant_revoke_failed", { clientId: row.client_id, attempts, nextAttemptAt: next, message: result.error });
    pending = true;
  }
  return { pending, abandoned };
};
