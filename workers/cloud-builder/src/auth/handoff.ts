import { isAppIntegrityPurpose } from "@stella/contracts/app-integrity";
import {
  MAX_STATUS_ATTEMPT_IDS,
  SIGN_IN_ATTEMPT_ID_PATTERN,
  type SignInHandoffStatus,
  type SignInHandoffStatusEntry,
} from "@stella/contracts/auth-handoff";
import type { BetterAuthPlugin } from "better-auth";
import { Effect } from "effect";
import { createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { symmetricDecrypt, symmetricEncrypt, type SecretConfig } from "better-auth/crypto";
import { isDisposableEmail } from "./disposable-email-domains.js";
import { issueIntegrityNonce } from "./integrity.js";
import { readOttCookie, withClearedOttCookie } from "./ott-cookie.js";

type MagicLinkVerifyQuery = {
  token: string;
  callbackURL?: string;
  errorCallbackURL?: string;
  newUserCallbackURL?: string;
};

export type HandoffApi = {
  signInMagicLink(input: { body: { email: string; callbackURL: string }; headers: Headers }): Promise<unknown>;
  magicLinkVerify(input: { query: MagicLinkVerifyQuery; headers: Headers; asResponse: true }): Promise<Response>;
  verifyOneTimeToken(input: {
    body: { token: string };
    headers: Headers;
    returnHeaders: true;
  }): Promise<{ headers: Headers; response: { user?: { id?: unknown } } }>;
};

export type HandoffConfig = {
  env: Cloudflare.Env;
  backendUrl: string;
  websiteUrl: string;
  cipherKey: string | SecretConfig;
  browserClientOrigins: readonly string[];
  api: () => HandoffApi;
};

const MAGIC_LINK_EXPIRY_MS = 10 * 60_000;
const CLAIM_WINDOW_MS = 3 * 60_000;
const BROWSER_SOCIAL_HANDOFF_EXPIRY_MS = 3 * 60_000;
const MAX_CLAIM_ATTEMPTS = 5;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CLAIM_HASH_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CLAIM_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{32,64}$/;
const MAGIC_LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,256}$/;
const MAGIC_LINK_VERIFY_PATH = "/magic-link/verify";
const MAGIC_LINK_LANDING_PATH = "/link/open";
const OTT_PATTERN = /^[A-Za-z0-9._~-]{8,2048}$/;
const FORM_MEDIA_TYPE = "application/x-www-form-urlencoded";

type LinkRow = {
  request_id: string;
  email: string;
  status: string;
  from_user_id: string | null;
  claim_hash: string;
  token_enc: string | null;
  to_user_id: string | null;
  claim_attempts: number;
  expires_at: number;
  completed_at: number | null;
};

const noStore = {
  "cache-control": "no-store, max-age=0",
  pragma: "no-cache",
  "referrer-policy": "no-referrer",
};

const reply = (body: unknown, status = 200): Response => Response.json(body, { status, headers: noStore });
const fail = (status: number, error: string): Response => reply({ error }, status);

const bridgeResponse = (status: number, location?: string): Response =>
  new Response(null, {
    status,
    headers: {
      ...noStore,
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      ...(location ? { location } : {}),
    },
  });

const CONFIRM_COPY = {
  desktop: {
    title: "Finish signing in to Stella on your computer",
    detail: "You started signing in from the Stella app on your computer. Only continue if you did that just now.",
  },
  app: {
    title: "Finish signing in to the Stella app",
    detail: "You started signing in from the Stella app on your computer or phone. Only continue if you did that just now.",
  },
} as const;

const EMAIL_CONFIRM_COPY = {
  title: "Finish signing in to Stella",
  detail: "Continue to sign in with this email link. Only continue if you asked Stella for a sign-in link just now.",
} as const;

const TWIN_SUBMIT_WAIT_MS = 2_500;

const EXPIRED_COPY = {
  title: "This sign-in has expired",
  detail: "Go back to Stella and sign in again.",
} as const;

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const confirmPage = (
  copy: { title: string; detail: string },
  action: string | null,
  websiteUrl: string,
  redirectOrigins: readonly string[] = [],
): Response =>
  new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(copy.title)}</title>
<style>
:root{color-scheme:light dark;--bg:#f2f4f8;--card:#fff;--ink:#161616;--muted:rgba(22,22,22,.6);--line:rgba(22,22,22,.08)}
@media (prefers-color-scheme:dark){:root{--bg:#111214;--card:#1b1c1f;--ink:#f2f2f2;--muted:rgba(242,242,242,.62);--line:rgba(242,242,242,.1)}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{box-sizing:border-box;width:min(440px,calc(100vw - 32px));background:var(--card);border:1px solid var(--line);border-radius:12px;padding:36px 32px}
h1{margin:0 0 8px;font-size:22px;line-height:1.2;letter-spacing:-.01em}
p{margin:0 0 28px;color:var(--muted)}
button{width:100%;padding:12px 16px;border:0;border-radius:999px;background:var(--ink);color:var(--bg);font:inherit;font-weight:600;cursor:pointer}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(copy.title)}</h1>
<p>${escapeHtml(copy.detail)}</p>
${action ? `<form method="post" action="${escapeHtml(action)}"><button type="submit">Continue</button></form>` : ""}
</main>
</body>
</html>`,
    {
      status: 200,
      headers: {
        ...noStore,
        "content-type": "text/html; charset=utf-8",
        "referrer-policy": "same-origin",
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${["'self'", websiteUrl, ...redirectOrigins].join(" ")}; frame-ancestors 'none'; base-uri 'none'`,
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
      },
    },
  );

const isSameOriginPost = (request: Request | undefined): boolean => {
  if (!request || request.method !== "POST") return false;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  return request.headers.get("origin") === new URL(request.url).origin;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const sha256Base64Url = async (value: string): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

const hashesMatch = (a: string, b: string): boolean => {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let index = 0; index < 64; index += 1) diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return diff === 0;
};

const normalizeReturnTarget = (rawReturnTo: string, requestOrigin: string): string | null => {
  if (!rawReturnTo || !requestOrigin || requestOrigin === "null") return null;
  try {
    const target = new URL(rawReturnTo);
    const origin = new URL(requestOrigin);
    if (origin.pathname !== "/" || origin.search || origin.hash) return null;
    if (target.origin !== origin.origin) return null;
    if (target.username || target.password || target.search || target.hash) return null;
    const loopback =
      target.protocol === "http:" && (target.hostname === "localhost" || target.hostname === "127.0.0.1");
    if (target.protocol !== "https:" && !loopback) return null;
    return target.toString();
  } catch {
    return null;
  }
};

const sessionTokenOf = (result: { headers: Headers; response: { user?: { id?: unknown } } }) => ({
  token: result.headers.get("set-auth-token")?.trim() ?? "",
  userId: typeof result.response?.user?.id === "string" ? result.response.user.id : "",
});

export const magicLinkLandingUrl = (verifyUrl: string): string => {
  const url = new URL(verifyUrl);
  url.pathname = url.pathname.replace(new RegExp(`${MAGIC_LINK_VERIFY_PATH}$`), MAGIC_LINK_LANDING_PATH);
  return url.toString();
};

export const stellaHandoff = (config: HandoffConfig) => {
  const db = (): D1Database => {
    if (!config.env.DB) throw new Error("D1 is not bound.");
    return config.env.DB;
  };
  const encrypt = (token: string) => symmetricEncrypt({ key: config.cipherKey, data: token });
  const doneRedirect = (status = 302) => bridgeResponse(status, `${config.websiteUrl}/auth/callback?done=true`);

  const linkRow = (requestId: string) =>
    db().prepare("SELECT * FROM auth_link_requests WHERE request_id = ?").bind(requestId).first<LinkRow>();

  // A client-made attempt id lets the app watch its request before the start reply arrives. Sending
  // it again (a lost reply, a resend of the same attempt) is the same request only with the same
  // claim hash and email; the id alone never takes over another request.
  const startLinkRequest = async (row: {
    attemptId: string;
    email: string;
    claimHash: string;
  }): Promise<{ requestId: string; expiresAt: number; repeat: boolean } | null> => {
    const now = Date.now();
    const requestId = row.attemptId || crypto.randomUUID();
    const expiresAt = now + MAGIC_LINK_EXPIRY_MS;
    const inserted = await db()
      .prepare(
        `INSERT INTO auth_link_requests
           (request_id, email, status, from_user_id, claim_hash, token_enc, expires_at, created_at)
         VALUES (?, ?, 'pending', NULL, ?, NULL, ?, ?)
         ON CONFLICT (request_id) DO NOTHING`,
      )
      .bind(requestId, row.email, row.claimHash, expiresAt, now)
      .run();
    if ((inserted.meta.changes ?? 0) > 0) return { requestId, expiresAt, repeat: false };
    const existing = await linkRow(requestId);
    const same =
      existing?.status === "pending" &&
      existing.expires_at > now &&
      existing.email === row.email &&
      hashesMatch(existing.claim_hash, row.claimHash);
    return same ? { requestId, expiresAt: existing.expires_at, repeat: true } : null;
  };

  const started = (requestId: string, expiresAt: number, extra: Record<string, unknown> = {}) =>
    reply({ requestId, ...extra, expiresAt, expiresInMs: Math.max(0, expiresAt - Date.now()) });

  const statusEntry = (row: LinkRow | null, now: number): SignInHandoffStatusEntry => {
    if (!row) return { status: "missing" };
    if (now > row.expires_at) return { status: "expired" };
    const status: SignInHandoffStatus = row.status === "completed" || row.status === "claimed" ? "completed" : "pending";
    return { status, expiresInMs: row.expires_at - now };
  };

  const linkRows = async (requestIds: string[]): Promise<Map<string, LinkRow>> => {
    if (requestIds.length === 0) return new Map();
    const { results } = await db()
      .prepare(`SELECT * FROM auth_link_requests WHERE request_id IN (${requestIds.map(() => "?").join(", ")})`)
      .bind(...requestIds)
      .all<LinkRow>();
    return new Map(results.map((row) => [row.request_id, row]));
  };

  const attemptIdOf = (body: Record<string, unknown>): string | null => {
    if (body.attemptId === undefined) return "";
    const attemptId = text(body.attemptId);
    return SIGN_IN_ATTEMPT_ID_PATTERN.test(attemptId) ? attemptId : null;
  };

  const completeLinkRequest = async (requestId: string, token: string, toUserId: string) => {
    const tokenEnc = await encrypt(token);
    await db()
      .prepare(
        `UPDATE auth_link_requests SET status = 'completed', token_enc = ?, to_user_id = ?, completed_at = ?
          WHERE request_id = ? AND status = 'pending' AND expires_at > ?`,
      )
      .bind(tokenEnc, toUserId, Date.now(), requestId, Date.now())
      .run();
  };

  const exchangeOtt = async (ott: string) => {
    try {
      return sessionTokenOf(
        await config.api().verifyOneTimeToken({ body: { token: ott }, headers: new Headers(), returnHeaders: true }),
      );
    } catch {
      // Never log the thrown value: it may echo the one-time credential.
      console.error("[auth] Server-side OTT verification failed");
      return { token: "", userId: "" };
    }
  };

  const releaseToApp = async (
    ctx: { query?: Record<string, unknown>; headers?: Headers; request?: Request },
    copy: { title: string; detail: string },
    path: string,
  ): Promise<Response> => {
    const requestId = text(ctx.query?.requestId);
    const ott = readOttCookie(ctx.headers);
    const row = REQUEST_ID_PATTERN.test(requestId) ? await linkRow(requestId) : null;
    const isPost = ctx.request?.method === "POST";
    // A row that is gone or completed already reached the app (or a twin
    // submit did), so the browser can say it's done. A pending one that
    // can't finish here must say so, or the browser claims success while
    // the app never signs in.
    const stale = row?.status === "pending" ? (row.expires_at <= Date.now() ? "expired" : !ott ? "no_cookie" : null) : null;
    const expiredPage = (reason: string) => {
      console.warn(JSON.stringify({ event: "auth_handoff_stale", path, method: isPost ? "POST" : "GET", reason }));
      return withClearedOttCookie(confirmPage(EXPIRED_COPY, null, config.websiteUrl));
    };
    if (!isPost) {
      if (stale) return expiredPage(stale);
      if (row?.status !== "pending") return withClearedOttCookie(doneRedirect());
      const action = `${config.backendUrl}/api/auth${path}?requestId=${encodeURIComponent(requestId)}`;
      return confirmPage(copy, action, config.websiteUrl);
    }
    if (!isSameOriginPost(ctx.request)) return bridgeResponse(403);
    if (stale) return expiredPage(stale);
    if (row?.status === "pending") {
      const { token, userId } = await exchangeOtt(ott);
      if (token && userId) {
        await completeLinkRequest(requestId, token, userId);
      } else {
        // A double-click sends two POSTs with one token: the browser shows
        // the second, whose exchange fails while the first may still be
        // finishing. Only call it expired if nothing completes the row.
        let after = await linkRow(requestId);
        if (after?.status === "pending") {
          await Effect.runPromise(Effect.sleep(TWIN_SUBMIT_WAIT_MS));
          after = await linkRow(requestId);
        }
        if (after?.status === "pending") return expiredPage("ott_rejected");
      }
    }
    return withClearedOttCookie(doneRedirect(303));
  };

  const landingQuery = (query: Record<string, unknown> | undefined): MagicLinkVerifyQuery | null => {
    const token = text(query?.token);
    if (!MAGIC_LINK_TOKEN_PATTERN.test(token)) return null;
    const out: MagicLinkVerifyQuery = { token };
    for (const key of ["callbackURL", "errorCallbackURL", "newUserCallbackURL"] as const) {
      const value = text(query?.[key]);
      if (value) out[key] = value;
    }
    return out;
  };

  const landingAction = (query: MagicLinkVerifyQuery): string =>
    `${config.backendUrl}/api/auth${MAGIC_LINK_LANDING_PATH}?${new URLSearchParams(query).toString()}`;

  // Read straight from the table: Better Auth's own lookup also prunes expired rows, and a page a
  // mail scanner opens must change nothing.
  const magicLinkUsable = async (token: string): Promise<boolean> => {
    const row = await db()
      .prepare(
        `SELECT "expiresAt" AS expiresAt FROM "verification" WHERE "identifier" = ? ORDER BY "createdAt" DESC LIMIT 1`,
      )
      .bind(`magic-link:${await sha256Base64Url(token)}`)
      .first<{ expiresAt: string | number }>();
    if (!row) return false;
    const at = typeof row.expiresAt === "number" ? row.expiresAt : Date.parse(row.expiresAt);
    return Number.isFinite(at) && at > Date.now();
  };

  const handoffRequestOf = (query: MagicLinkVerifyQuery): string | null => {
    if (!query.callbackURL) return null;
    try {
      const target = new URL(query.callbackURL);
      const verify = new URL(`${config.backendUrl}/api/auth/link/verify`);
      if (target.origin !== verify.origin || target.pathname !== verify.pathname) return null;
      const requestId = target.searchParams.get("requestId") ?? "";
      return REQUEST_ID_PATTERN.test(requestId) ? requestId : null;
    } catch {
      return null;
    }
  };

  const openMagicLink = async (ctx: {
    query?: Record<string, unknown>;
    request?: Request;
    context: { isTrustedOrigin(url: string, settings?: { allowRelativePaths: boolean }): boolean };
  }): Promise<Response> => {
    const isPost = ctx.request?.method === "POST";
    const expiredPage = (reason: string) => {
      console.warn(JSON.stringify({ event: "auth_magic_link_stale", method: isPost ? "POST" : "GET", reason }));
      return confirmPage(EXPIRED_COPY, null, config.websiteUrl);
    };
    const query = landingQuery(ctx.query);
    if (!query) return expiredPage("malformed");
    for (const value of [query.callbackURL, query.errorCallbackURL, query.newUserCallbackURL]) {
      if (!value) continue;
      let decoded = "";
      try {
        decoded = decodeURIComponent(value);
      } catch {
        return bridgeResponse(403);
      }
      if (!ctx.context.isTrustedOrigin(decoded, { allowRelativePaths: true })) return bridgeResponse(403);
    }
    const requestId = handoffRequestOf(query);
    const row = requestId ? await linkRow(requestId) : null;
    if (requestId) {
      if (row && row.status !== "pending") return doneRedirect(isPost ? 303 : 302);
      if (!row || row.expires_at <= Date.now()) return expiredPage("request_expired");
    }
    if (!isPost) {
      if (!(await magicLinkUsable(query.token))) return expiredPage("link_used_or_expired");
      // A form's redirect must also pass form-action, so the page allows where the link returns to.
      const redirectOrigins = [query.callbackURL, query.errorCallbackURL, query.newUserCallbackURL].flatMap((value) => {
        try {
          return value ? [new URL(decodeURIComponent(value), config.backendUrl).origin] : [];
        } catch {
          return [];
        }
      });
      return confirmPage(
        requestId ? CONFIRM_COPY.app : EMAIL_CONFIRM_COPY,
        landingAction(query),
        config.websiteUrl,
        redirectOrigins,
      );
    }
    if (!isSameOriginPost(ctx.request)) return bridgeResponse(403);
    const headers = new Headers(ctx.request?.headers);
    if (!requestId) {
      return await config.api().magicLinkVerify({ query, headers, asResponse: true });
    }
    // The app's own request: the link is spent here, on the confirming click, and the session goes
    // to the request the app is polling.
    const verified = await config
      .api()
      .magicLinkVerify({ query: { token: query.token }, headers, asResponse: true })
      .catch(() => null);
    const token = verified?.status === 200 ? (verified.headers.get("set-auth-token")?.trim() ?? "") : "";
    const body = token ? ((await verified!.json().catch(() => null)) as { user?: { id?: unknown } } | null) : null;
    const userId = typeof body?.user?.id === "string" ? body.user.id : "";
    if (token && userId) {
      await completeLinkRequest(requestId, token, userId);
      return doneRedirect(303);
    }
    let after = await linkRow(requestId);
    if (after?.status === "pending") {
      await Effect.runPromise(Effect.sleep(TWIN_SUBMIT_WAIT_MS));
      after = await linkRow(requestId);
    }
    if (after && after.status !== "pending") return doneRedirect(303);
    return expiredPage("link_rejected");
  };

  return {
    id: "stella-handoff",
    hooks: {
      before: [
        {
          // Better Auth spends the email link on a GET, so a mail scanner opening it would use it
          // up. Browser visits go to the confirming page instead; only its POST spends the link.
          // Server-side calls carry no request and are unaffected.
          matcher: (ctx) => ctx.path === MAGIC_LINK_VERIFY_PATH && Boolean(ctx.request),
          handler: createAuthMiddleware(async (ctx) => {
            const search = ctx.request ? new URL(ctx.request.url).search : "";
            throw ctx.redirect(`${config.backendUrl}/api/auth${MAGIC_LINK_LANDING_PATH}${search}`);
          }),
        },
      ],
    },
    endpoints: {
      linkOpen: createAuthEndpoint(
        MAGIC_LINK_LANDING_PATH,
        { method: ["GET", "POST"], metadata: { allowedMediaTypes: [FORM_MEDIA_TYPE] } },
        async (ctx) => openMagicLink(ctx),
      ),

      linkSend: createAuthEndpoint("/link/send", { method: "POST" }, async (ctx) => {
        const body = isRecord(ctx.body) ? ctx.body : null;
        if (!body) return fail(400, "Invalid JSON body");
        const email = text(body.email).toLowerCase();
        if (!email || !EMAIL_PATTERN.test(email)) return fail(400, "A valid email is required.");
        if (isDisposableEmail(email)) return reply({ error: "email_not_supported" }, 400);
        const claimHash = text(body.claimHash);
        if (!CLAIM_HASH_PATTERN.test(claimHash)) return fail(400, "A valid claimHash is required");
        const attemptId = attemptIdOf(body);
        if (attemptId === null) return fail(400, "A valid attemptId is required");
        const request = await startLinkRequest({ attemptId, email, claimHash });
        if (!request) return reply({ error: "attempt_conflict" }, 409);
        const { requestId, expiresAt } = request;
        try {
          await config.api().signInMagicLink({
            body: { email, callbackURL: `${config.backendUrl}/api/auth/link/verify?requestId=${encodeURIComponent(requestId)}` },
            headers: new Headers({ origin: config.backendUrl }),
          });
        } catch (error) {
          console.error("[auth] Failed to send magic link:", error instanceof Error ? error.message : String(error));
          return fail(500, "Failed to send sign-in email.");
        }
        return started(requestId, expiresAt);
      }),

      // `requestIds` (comma-separated) asks about every attempt a dialog still waits on at once;
      // older clients send only `requestId` and read the top-level status.
      linkStatus: createAuthEndpoint("/link/status", { method: "GET" }, async (ctx) => {
        const requestId = text(ctx.query?.requestId);
        if (!requestId) return fail(400, "requestId is required");
        const now = Date.now();
        const others = text(ctx.query?.requestIds)
          .split(",")
          .map((id) => id.trim())
          .filter((id) => REQUEST_ID_PATTERN.test(id));
        const asked = [...new Set([requestId, ...others].filter((id) => REQUEST_ID_PATTERN.test(id)))].slice(
          0,
          MAX_STATUS_ATTEMPT_IDS + 1,
        );
        const rows = await linkRows(asked);
        const row = rows.get(requestId) ?? null;
        if (others.length === 0) {
          if (!row) return fail(404, "Request not found");
          return reply(statusEntry(row, now));
        }
        const attempts = Object.fromEntries(asked.map((id) => [id, statusEntry(rows.get(id) ?? null, now)]));
        return reply({ ...statusEntry(row, now), attempts });
      }),

      linkClaim: createAuthEndpoint("/link/claim", { method: "POST" }, async (ctx) => {
        const body = isRecord(ctx.body) ? ctx.body : {};
        const requestId = text(body.requestId);
        const claimSecret = text(body.claimSecret);
        if (!REQUEST_ID_PATTERN.test(requestId) || !CLAIM_SECRET_PATTERN.test(claimSecret)) {
          return fail(400, "Unable to claim sign-in");
        }
        const row = await linkRow(requestId);
        if (!row) return fail(400, "Unable to claim sign-in");
        const attempts = row.claim_attempts + 1;
        if (attempts > MAX_CLAIM_ATTEMPTS) {
          await db().prepare("DELETE FROM auth_link_requests WHERE request_id = ?").bind(requestId).run();
          return fail(400, "Unable to claim sign-in");
        }
        const now = Date.now();
        const fresh =
          (row.status === "completed" || row.status === "claimed") &&
          row.completed_at !== null &&
          now <= row.completed_at + CLAIM_WINDOW_MS &&
          now <= row.expires_at;
        if (!fresh || !row.token_enc || !hashesMatch(row.claim_hash, await sha256Base64Url(claimSecret))) {
          await db()
            .prepare("UPDATE auth_link_requests SET claim_attempts = ? WHERE request_id = ?")
            .bind(attempts, requestId)
            .run();
          return fail(400, "Unable to claim sign-in");
        }
        // The session was made when the browser confirmed; a claim only hands it over. The same
        // proven client asking again inside the claim window (its first reply was lost) gets the
        // same session, never a second one.
        if (row.status === "claimed") {
          console.log(JSON.stringify({ event: "auth_link_claim_repeat" }));
        } else {
          await db()
            .prepare("UPDATE auth_link_requests SET status = 'claimed' WHERE request_id = ? AND status = 'completed'")
            .bind(requestId)
            .run();
        }
        try {
          const token = await symmetricDecrypt({ key: config.cipherKey, data: row.token_enc });
          if (!token.trim()) throw new Error("empty token");
          return reply({ token });
        } catch {
          console.error("[auth] Sign-in claim decryption failed");
          return fail(500, "Unable to claim sign-in");
        }
      }),

      linkVerify: createAuthEndpoint(
        "/link/verify",
        { method: ["GET", "POST"], metadata: { allowedMediaTypes: [FORM_MEDIA_TYPE] } },
        async (ctx) => releaseToApp(ctx, CONFIRM_COPY.app, "/link/verify"),
      ),

      desktopSocialStart: createAuthEndpoint("/desktop-social/start", { method: "POST" }, async (ctx) => {
        const body = isRecord(ctx.body) ? ctx.body : null;
        if (!body) return fail(400, "Invalid JSON body");
        const claimHash = text(body.claimHash);
        if (!CLAIM_HASH_PATTERN.test(claimHash)) return fail(400, "A valid claimHash is required");
        const attemptId = attemptIdOf(body);
        if (attemptId === null) return fail(400, "A valid attemptId is required");
        const request = await startLinkRequest({ attemptId, email: "desktop-social:google", claimHash });
        if (!request) return reply({ error: "attempt_conflict" }, 409);
        const { requestId, expiresAt } = request;
        const callbackURL = `${config.backendUrl}/api/auth/desktop-social/verify?requestId=${encodeURIComponent(requestId)}`;
        return started(requestId, expiresAt, { callbackURL });
      }),

      desktopSocialVerify: createAuthEndpoint(
        "/desktop-social/verify",
        { method: ["GET", "POST"], metadata: { allowedMediaTypes: [FORM_MEDIA_TYPE] } },
        async (ctx) => releaseToApp(ctx, CONFIRM_COPY.desktop, "/desktop-social/verify"),
      ),

      browserSocialStart: createAuthEndpoint("/browser-social/start", { method: "POST" }, async (ctx) => {
        const origin = ctx.headers?.get("origin") ?? "";
        const body = isRecord(ctx.body) ? ctx.body : null;
        if (!body) return fail(400, "Invalid JSON body");
        if (!config.browserClientOrigins.includes(origin)) return fail(400, "Invalid browser auth return target.");
        const returnTo = normalizeReturnTarget(text(body.returnTo), origin);
        if (!returnTo) return fail(400, "Invalid browser auth return target.");
        const requestId = crypto.randomUUID();
        const now = Date.now();
        const callbackURL = `${config.backendUrl}/api/auth/browser-social/verify?requestId=${encodeURIComponent(requestId)}`;
        await db()
          .prepare(
            `INSERT INTO auth_browser_handoffs
               (request_id, provider, from_user_id, return_origin, return_to, status, expires_at, created_at)
             VALUES (?, 'google', '', ?, ?, 'pending', ?, ?)`,
          )
          .bind(requestId, origin, returnTo, now + BROWSER_SOCIAL_HANDOFF_EXPIRY_MS, now)
          .run();
        return reply({ callbackURL });
      }),

      browserSocialVerify: createAuthEndpoint("/browser-social/verify", { method: "GET" }, async (ctx) => {
        const requestId = text(ctx.query?.requestId);
        const ott = readOttCookie(ctx.headers);
        if (!REQUEST_ID_PATTERN.test(requestId) || !ott || !OTT_PATTERN.test(ott)) return bridgeResponse(400);
        const consumed = await db()
          .prepare(
            `UPDATE auth_browser_handoffs SET status = 'consumed', consumed_at = ?
              WHERE request_id = ? AND status = 'pending' AND expires_at > ?
              RETURNING return_origin AS returnOrigin, return_to AS returnTo`,
          )
          .bind(Date.now(), requestId, Date.now())
          .first<{ returnOrigin: string; returnTo: string }>();
        if (!consumed) return bridgeResponse(410);
        const returnTo = normalizeReturnTarget(consumed.returnTo, consumed.returnOrigin);
        if (!returnTo) return bridgeResponse(400);
        const target = new URL(returnTo);
        target.hash = new URLSearchParams({ ott }).toString();
        return withClearedOttCookie(bridgeResponse(302, target.toString()));
      }),

      integrityChallenge: createAuthEndpoint("/integrity/challenge", { method: "POST" }, async (ctx) => {
        const purpose = isRecord(ctx.body) ? ctx.body.purpose : undefined;
        if (!isAppIntegrityPurpose(purpose)) return reply({ error: "invalid_purpose" }, 400);
        return reply(await issueIntegrityNonce(config.env, purpose));
      }),
    },
  } satisfies BetterAuthPlugin;
};
