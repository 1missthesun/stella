import { cloudAgentCaps } from "./selfhost/owner-mode.js";

const DEFAULT_IDLE_MS = 10 * 60_000;
const TOUCH_EVERY_MS = 60_000;

export class CloudAgentCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudAgentCapError";
  }
}

type CapEnv = { DB?: D1Database; SANDBOX_IDLE_TIMEOUT_MS?: string };

const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7);

const monthStart = (ms: number): number => {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
};

const nextMonthStart = (ms: number): number => {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
};

// Splits [startedAt, endedAt) at UTC month starts. Each piece's seconds are differences of the rounded running total,
// so the pieces add up to exactly the run's rounded seconds.
const secondsByMonth = (startedAt: number, endedAt: number): Array<{ month: string; seconds: number }> => {
  const elapsed = (at: number): number => Math.round((at - startedAt) / 1000);
  const pieces: Array<{ month: string; seconds: number }> = [];
  for (let from = startedAt; from < endedAt; ) {
    const to = Math.min(endedAt, nextMonthStart(from));
    const seconds = elapsed(to) - elapsed(from);
    if (seconds > 0) pieces.push({ month: monthOf(from), seconds });
    from = to;
  }
  return pieces;
};

const idleMs = (env: CapEnv): number => {
  const value = Number(env.SANDBOX_IDLE_TIMEOUT_MS);
  return Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_IDLE_MS;
};

const capsOf = (env: CapEnv) => {
  const caps = cloudAgentCaps(env);
  return caps.monthlyHours > 0 || caps.maxConcurrent > 0 ? caps : null;
};

const settleStale = async (db: D1Database, env: CapEnv, now: number): Promise<void> => {
  const cutoff = now - idleMs(env) - TOUCH_EVERY_MS;
  const { results } = await db
    .prepare("SELECT sandbox, started_at, last_seen FROM cloud_container_runs WHERE last_seen < ?")
    .bind(cutoff)
    .all<{ sandbox: string; started_at: number; last_seen: number }>();
  for (const row of results) {
    await settleRow(db, row, row.last_seen + idleMs(env), row.last_seen);
  }
};

// One batch (one transaction) both books the run and removes its row, and every write is conditioned on the same
// still-present row, so of two settlers that read the same run only the first books anything. A stale settle also
// requires the heartbeat it read, so a run that was touched since is left alone.
const settleRow = async (
  db: D1Database,
  run: { sandbox: string; started_at: number },
  endedAt: number,
  staleLastSeen?: number,
): Promise<void> => {
  const match =
    staleLastSeen === undefined
      ? { sql: "sandbox = ? AND started_at = ?", args: [run.sandbox, run.started_at] }
      : { sql: "sandbox = ? AND started_at = ? AND last_seen = ?", args: [run.sandbox, run.started_at, staleLastSeen] };
  await db.batch([
    ...secondsByMonth(run.started_at, endedAt).map(({ month, seconds }) =>
      db
        .prepare(
          `INSERT INTO cloud_container_months (month, seconds)
           SELECT ?, ? FROM cloud_container_runs WHERE ${match.sql}
           ON CONFLICT(month) DO UPDATE SET seconds = seconds + excluded.seconds`,
        )
        .bind(month, seconds, ...match.args),
    ),
    db.prepare(`DELETE FROM cloud_container_runs WHERE ${match.sql}`).bind(...match.args),
  ]);
};

const concurrencyRefusal = (maxConcurrent: number): CloudAgentCapError =>
  new CloudAgentCapError(
    `This Stella server runs at most ${maxConcurrent} cloud containers at once, and that many are busy. Wait for one to finish, or run the agent on one of your computers. (The owner can raise STELLA_CLOUD_AGENT_MAX_CONCURRENT.)`,
  );

/**
 * Books a slot for `sandbox` before its container starts. The capacity check
 * and the booking are one conditional write, so two sandboxes starting at once
 * can't both take the last slot; a sandbox that already holds a row keeps it.
 */
export const admitContainerStart = async (env: CapEnv, sandbox: string, now = Date.now()): Promise<void> => {
  const caps = await readContainerCaps(env, sandbox, now);
  if (!caps) return;
  const booked = await env.DB!
    .prepare(
      `INSERT INTO cloud_container_runs (sandbox, started_at, last_seen)
       SELECT ?, ?, ?
       WHERE ? <= 0
          OR EXISTS (SELECT 1 FROM cloud_container_runs WHERE sandbox = ?)
          OR (SELECT COUNT(*) FROM cloud_container_runs WHERE sandbox != ?) < ?
       ON CONFLICT(sandbox) DO UPDATE SET last_seen = excluded.last_seen`,
    )
    .bind(sandbox, now, now, caps.maxConcurrent, sandbox, sandbox, caps.maxConcurrent)
    .run();
  if (booked.meta.changes === 0) throw concurrencyRefusal(caps.maxConcurrent);
};

export const checkContainerCaps = async (env: CapEnv, sandbox = "", now = Date.now()): Promise<boolean> =>
  (await readContainerCaps(env, sandbox, now)) !== null;

const readContainerCaps = async (
  env: CapEnv,
  sandbox: string,
  now: number,
): Promise<ReturnType<typeof cloudAgentCaps> | null> => {
  const caps = capsOf(env);
  if (!caps || !env.DB) return null;
  const db = env.DB;
  await settleStale(db, env, now);
  const { results: running } = await db
    .prepare("SELECT sandbox, started_at FROM cloud_container_runs WHERE sandbox != ?")
    .bind(sandbox)
    .all<{ sandbox: string; started_at: number }>();
  if (caps.maxConcurrent > 0 && running.length >= caps.maxConcurrent) {
    throw concurrencyRefusal(caps.maxConcurrent);
  }
  if (caps.monthlyHours > 0) {
    const month = await db
      .prepare("SELECT seconds FROM cloud_container_months WHERE month = ?")
      .bind(monthOf(now))
      .first<{ seconds: number }>();
    const since = monthStart(now);
    const usedSeconds =
      (month?.seconds ?? 0) +
      running.reduce((sum, row) => sum + Math.max(0, (now - Math.max(row.started_at, since)) / 1000), 0);
    if (usedSeconds >= caps.monthlyHours * 3600) {
      throw new CloudAgentCapError(
        `This Stella server's cloud agents have used their ${caps.monthlyHours} container-hours for this month, so cloud agents are paused until the 1st. Run agents on one of your computers meanwhile. (The owner can raise STELLA_CLOUD_AGENT_MONTHLY_HOURS.)`,
      );
    }
  }
  return caps;
};

const lastTouch = new Map<string, number>();

export const touchContainer = async (env: CapEnv, sandbox: string, now = Date.now()): Promise<void> => {
  if (!capsOf(env) || !env.DB) return;
  if (now - (lastTouch.get(sandbox) ?? 0) < TOUCH_EVERY_MS) return;
  lastTouch.set(sandbox, now);
  await env.DB.prepare("UPDATE cloud_container_runs SET last_seen = ? WHERE sandbox = ?").bind(now, sandbox).run();
};

export const settleContainer = async (env: CapEnv, sandbox: string, now = Date.now()): Promise<void> => {
  if (!capsOf(env) || !env.DB) return;
  lastTouch.delete(sandbox);
  const row = await env.DB.prepare("SELECT started_at FROM cloud_container_runs WHERE sandbox = ?")
    .bind(sandbox)
    .first<{ started_at: number }>();
  if (row) await settleRow(env.DB, { sandbox, started_at: row.started_at }, now);
};
