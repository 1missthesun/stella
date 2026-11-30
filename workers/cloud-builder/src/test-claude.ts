export const TEST_CLAUDE_EMAIL = "claude@test.stella.local";

const TEST_ACCOUNT_SUFFIX = "@test.stella.local";

const testClaudeToken = (env: unknown): string | null => {
  const record = env as Record<string, unknown>;
  if (record.STELLA_TEST_ACCOUNTS !== "1") return null;
  const token = record.STELLA_TEST_CLAUDE_OAUTH_TOKEN;
  return typeof token === "string" && token.trim().startsWith("sk-ant-oat") ? token.trim() : null;
};

export const testClaudeConfigured = (env: unknown): boolean => testClaudeToken(env) !== null;

export const isTestAccountOwner = async (env: unknown, ownerId: string): Promise<boolean> => {
  if (!testClaudeConfigured(env)) return false;
  const db = (env as { DB?: D1Database }).DB;
  if (!db) return false;
  const row = await db
    .prepare('SELECT "email", "emailVerified" FROM "user" WHERE "id" = ?')
    .bind(ownerId)
    .first<{ email: string | null; emailVerified: number | boolean | null }>();
  const email = row?.email?.trim().toLowerCase() ?? "";
  return Boolean(row?.emailVerified) && email.endsWith(TEST_ACCOUNT_SUFFIX);
};

/** The dev test Claude login's access token (setup token: no refresh token, never renewed). */
export const testClaudeAccessToken = (env: unknown): string | null => testClaudeToken(env);
