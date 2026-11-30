// A cloud Claude Code process never holds a refresh token. The owner's store
// (OwnerGate) is the one place that renews each Claude login; a turn gets an
// access token at its start and asks for a newer one through its turn broker
// when that token is about to end or Anthropic refused it.

export const CLOUD_CLAUDE_TOKEN_BROKER_PATH = "/api/cloud/claude-token";

/** A turn starts only with an access token that lasts at least this long. */
export const CLOUD_CLAUDE_TOKEN_MIN_VALID_MS = 15 * 60_000;

/** A running Claude Code asks for a newer token this long before its own ends. */
export const CLOUD_CLAUDE_TOKEN_RENEW_BEFORE_MS = 10 * 60_000;

export type CloudClaudeToken = {
  accessToken: string;
  /** When Anthropic stops taking the access token (ms since epoch). */
  expiresAt: number;
  subscriptionType?: string;
  rateLimitTier?: string;
};

export type CloudClaudeTokenRefusal = "ended" | "missing" | "unavailable";

export type CloudClaudeTokenAnswer =
  | { ok: true; token: CloudClaudeToken }
  | { ok: false; reason: CloudClaudeTokenRefusal; message: string };

/**
 * `held` is the access token the asker has. `refused` says Anthropic turned
 * that token down, so a stored token equal to it must be renewed even when it
 * looks unexpired.
 */
export type CloudClaudeTokenBrokerRequest = {
  turnId: string;
  key: string;
  held?: string;
  refused?: boolean;
};

const TOKEN_PATTERN = /^[\x21-\x7e]{16,4096}$/u;

const shortText = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max ? value.trim() : undefined;

export const parseCloudClaudeToken = (value: unknown): CloudClaudeToken | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.accessToken !== "string" || !TOKEN_PATTERN.test(row.accessToken)) return null;
  if (typeof row.expiresAt !== "number" || !Number.isSafeInteger(row.expiresAt) || row.expiresAt <= 0) {
    return null;
  }
  const subscriptionType = shortText(row.subscriptionType, 64);
  const rateLimitTier = shortText(row.rateLimitTier, 128);
  return {
    accessToken: row.accessToken,
    expiresAt: row.expiresAt,
    ...(subscriptionType ? { subscriptionType } : {}),
    ...(rateLimitTier ? { rateLimitTier } : {}),
  };
};

export const parseCloudClaudeTokenAnswer = (value: unknown): CloudClaudeTokenAnswer | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.ok === true) {
    const token = parseCloudClaudeToken(row.token);
    return token ? { ok: true, token } : null;
  }
  if (row.ok !== false) return null;
  const reason = row.reason;
  if (reason !== "ended" && reason !== "missing" && reason !== "unavailable") return null;
  return { ok: false, reason, message: shortText(row.message, 2_000) ?? "" };
};
