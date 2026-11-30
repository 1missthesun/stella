// A cloud Claude login has one authoritative copy of Claude Code's own
// `.credentials.json`, kept by the owner's store. Turn containers hold a copy
// without the refresh token, so their Claude Code can use the login but never
// renew it. When the access token is about to end, one container at a time
// takes the account's lease, lets an unmodified Claude Code renew it from the
// full file, and hands the file Claude Code wrote back before the lease ends.

export const CLOUD_CLAUDE_LOGIN_BROKER_PATH = "/api/cloud/claude/login";

/**
 * Claude Code renews its login on its next request once the access token has
 * five minutes or less left. A container asks for the lease a little inside
 * that, so the Claude Code it starts renews at once.
 */
export const CLOUD_CLAUDE_LOGIN_RENEW_BEFORE_MS = 4 * 60_000;

/** How long a lease lasts if its holder disappears. */
export const CLOUD_CLAUDE_LOGIN_LEASE_MS = 3 * 60_000;

export type CloudClaudeLoginRequest =
  | { action: "use"; key: string }
  | { action: "lease"; key: string; seen: number }
  | { action: "commit"; key: string; lease: string; credentials: string }
  | { action: "release"; key: string; lease: string };

export type CloudClaudeLoginRefusal = "missing" | "ended" | "busy" | "lost" | "unavailable";

/**
 * `file` is the copy a turn's Claude Code uses (no refresh token); only a
 * granted lease carries `credentials`, the full file, for the one Claude Code
 * allowed to renew it.
 */
export type CloudClaudeLoginAnswer =
  | { ok: true; version: number; file: string; expiresAt: number | null }
  | { ok: true; version: number; lease: string; credentials: string; expiresAt: number | null }
  | { ok: true; released: true }
  | { ok: false; reason: CloudClaudeLoginRefusal; message: string; retryMs?: number };

const REFUSALS = new Set<CloudClaudeLoginRefusal>(["missing", "ended", "busy", "lost", "unavailable"]);

const MAX_FILE = 16_384;

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

export const parseCloudClaudeLoginAnswer = (value: unknown): CloudClaudeLoginAnswer | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.ok === true) {
    if (row.released === true) return { ok: true, released: true };
    const version = finite(row.version);
    if (version === null) return null;
    const expiresAt = finite(row.expiresAt);
    if (typeof row.lease === "string" && typeof row.credentials === "string") {
      if (!/^[0-9a-f]{32}$/u.test(row.lease) || row.credentials.length > MAX_FILE) return null;
      return { ok: true, version, lease: row.lease, credentials: row.credentials, expiresAt };
    }
    if (typeof row.file !== "string" || row.file.length > MAX_FILE) return null;
    return { ok: true, version, file: row.file, expiresAt };
  }
  if (row.ok !== false) return null;
  const reason = row.reason as CloudClaudeLoginRefusal;
  if (!REFUSALS.has(reason)) return null;
  const retryMs = finite(row.retryMs);
  return {
    ok: false,
    reason,
    message: typeof row.message === "string" ? row.message.slice(0, 2_000) : "",
    ...(retryMs !== null ? { retryMs } : {}),
  };
};

/** Claude Code's credentials file, parsed; null when it isn't one. */
export const claudeCredentialsOf = (
  text: string,
): { oauth: Record<string, unknown>; whole: Record<string, unknown> } | null => {
  try {
    const whole = JSON.parse(text) as unknown;
    if (!whole || typeof whole !== "object" || Array.isArray(whole)) return null;
    const oauth = (whole as Record<string, unknown>).claudeAiOauth;
    if (!oauth || typeof oauth !== "object" || Array.isArray(oauth)) return null;
    if (typeof (oauth as Record<string, unknown>).accessToken !== "string") return null;
    return { oauth: oauth as Record<string, unknown>, whole: whole as Record<string, unknown> };
  } catch {
    return null;
  }
};

/**
 * The copy a turn's Claude Code gets: the same login minus everything that
 * lets it renew. With no refresh token Claude Code uses the access token
 * until it ends and never asks Anthropic for a new one; when the file changes
 * on disk it reads it again. `refreshTokenExpiresAt` and `loginEnded` go too,
 * so the copy reads as a live access-token login rather than an ended one.
 */
export const claudeUseCopy = (credentials: string): string | null => {
  const parsed = claudeCredentialsOf(credentials);
  if (!parsed) return null;
  const { refreshToken: _refresh, refreshTokenExpiresAt: _ends, loginEnded: _ended, ...use } = parsed.oauth;
  return JSON.stringify({ claudeAiOauth: use });
};

/** When the login's access token ends (ms), as Claude Code recorded it. */
export const claudeAccessExpiry = (credentials: string): number | null =>
  finite(claudeCredentialsOf(credentials)?.oauth.expiresAt);
