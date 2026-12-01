-- Sign in with Apple grants to revoke when their account is erased
-- (src/auth/apple-grants.ts). One row per Apple ID and Apple client (the web
-- Services ID or an iOS bundle id); token_enc is Apple's refresh token,
-- encrypted with the auth secret. No foreign key: a row outlives its user so a
-- failed revoke keeps retrying (attempts, next_attempt_at) after erasure.
CREATE TABLE IF NOT EXISTS apple_grants (
  user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  apple_sub TEXT NOT NULL,
  token_enc TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  last_error TEXT,
  PRIMARY KEY (user_id, client_id, apple_sub)
);

-- 1 when the person must remove Stella from their Apple Account themselves: an
-- Apple sign-in with no token kept to revoke, or a revoke Apple kept refusing.
ALTER TABLE account_deletions ADD COLUMN apple_manual INTEGER NOT NULL DEFAULT 0;
