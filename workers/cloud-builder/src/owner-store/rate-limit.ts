import { RpcError } from "./errors.js";
import type { OwnerDb } from "./registry.js";

export const RATE_LIMIT_MIGRATION = {
  id: "platform.2-rate-limits",
  statements: [
    `CREATE TABLE owner_rate_limits (
       scope TEXT PRIMARY KEY,
       window_start INTEGER NOT NULL,
       count INTEGER NOT NULL
     )`,
  ],
};

type RateWindow = { windowStart: number; count: number; persisted: boolean };

const SHORT_WINDOW_MS = 5 * 60_000;

export const enforceOwnerRateLimit = (
  db: OwnerDb,
  now: number,
  scope: string,
  limit: { count: number; windowMs: number },
  message: string,
): void => {
  const key = `rate-limit:${scope}`;
  const persistThreshold =
    limit.windowMs <= SHORT_WINDOW_MS
      ? Math.min(limit.count, Math.max(10, Math.floor(limit.count * 0.2)))
      : 1;
  let window = db.memory?.get(key) as RateWindow | undefined;
  if (!window || now - window.windowStart >= limit.windowMs) {
    if (!window) {
      const row = db.one<{ window_start: number; count: number }>(
        "SELECT window_start, count FROM owner_rate_limits WHERE scope = ?",
        scope,
      );
      window =
        row && now - row.window_start < limit.windowMs
          ? { windowStart: row.window_start, count: row.count, persisted: true }
          : undefined;
    } else {
      window = undefined;
    }
  }
  if (window) {
    if (window.count >= limit.count) {
      throw new RpcError("RATE_LIMITED", message, {
        retryAfterMs: window.windowStart + limit.windowMs - now,
      });
    }
    window.count += 1;
    if (!db.memory || window.count >= limit.count || (!window.persisted && window.count >= persistThreshold)) {
      db.run(
        `INSERT INTO owner_rate_limits (scope, window_start, count) VALUES (?, ?, ?)
         ON CONFLICT (scope) DO UPDATE SET window_start = excluded.window_start, count = excluded.count`,
        scope,
        window.windowStart,
        window.count,
      );
      window.persisted = true;
    }
    db.memory?.set(key, window);
    return;
  }
  const persistNow = !db.memory || persistThreshold <= 1;
  if (persistNow) {
    db.run(
      `INSERT INTO owner_rate_limits (scope, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT (scope) DO UPDATE SET window_start = excluded.window_start, count = 1`,
      scope,
      now,
    );
  }
  db.memory?.set(key, { windowStart: now, count: 1, persisted: persistNow } satisfies RateWindow);
};
