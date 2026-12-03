import { DurableObject } from "cloudflare:workers";
import { billingControl } from "../billing-control.js";
import { postAlert } from "../owner-enforcement.js";

const MINUTE_MS = 60_000;

/** Failures looked at together when deciding that a model is down rather than briefly busy. */
const WINDOW_MS = 10 * MINUTE_MS;
/** At least this many requests that found no provider within the window… */
const ALERT_MIN_FAILURES = 6;
/** …spread over at least this long (one turn's own retries span under a minute). */
const ALERT_MIN_SPAN_MS = 3 * MINUTE_MS;
/** While it stays down, another alert at most this often. */
const REALERT_INTERVAL_MS = 60 * MINUTE_MS;
/** No failure for this long after an alert: the model is announced as back. */
const RECOVERY_QUIET_MS = 15 * MINUTE_MS;
const KEEP_MS = 2 * 60 * MINUTE_MS;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS failures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    provider TEXT NOT NULL,
    upstream_status INTEGER,
    injected INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS failures_at ON failures(at)`,
  `CREATE TABLE IF NOT EXISTS alert_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    model TEXT NOT NULL,
    first_alerted_at INTEGER NOT NULL,
    last_alerted_at INTEGER NOT NULL
  )`,
];

export type RouteUnavailable = {
  /** The upstream model id, e.g. `deepseek/deepseek-v4.1-flash`. */
  model: string;
  displayName: string;
  /** The last provider tried, e.g. `openrouter`. */
  provider: string;
  upstreamStatus: number | null;
  /** Caused by a test account's dev fault switches, not by the provider. */
  injected: boolean;
  at: number;
};

type AlertRow = { model: string; first_alerted_at: number; last_alerted_at: number };

const iso = (at: number): string => new Date(at).toISOString();

/**
 * One per managed model (named by its upstream id): counts the requests that no provider
 * could serve after the gateway's retries and fallbacks, and raises an operator alert when
 * that keeps happening for minutes, then a recovery notice once it stops. Served requests
 * never reach it, so it costs nothing while a model is healthy.
 */
export class ManagedRouteHealth extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      for (const statement of SCHEMA) this.ctx.storage.sql.exec(statement);
    });
  }

  async recordUnavailable(event: RouteUnavailable): Promise<{ alerted: boolean }> {
    const sql = this.ctx.storage.sql;
    const at = Number.isFinite(event.at) ? event.at : Date.now();
    sql.exec("DELETE FROM failures WHERE at < ?", at - KEEP_MS);
    sql.exec(
      "INSERT INTO failures (at, provider, upstream_status, injected) VALUES (?, ?, ?, ?)",
      at,
      event.provider.slice(0, 64),
      event.upstreamStatus,
      event.injected ? 1 : 0,
    );
    const window = sql
      .exec<{ count: number; first_at: number | null; injected: number | null }>(
        "SELECT COUNT(*) AS count, MIN(at) AS first_at, SUM(injected) AS injected FROM failures WHERE at >= ?",
        at - WINDOW_MS,
      )
      .one();
    const span = window.first_at === null ? 0 : at - window.first_at;
    const sustained = window.count >= ALERT_MIN_FAILURES && span >= ALERT_MIN_SPAN_MS;
    const state = sql.exec<AlertRow>("SELECT model, first_alerted_at, last_alerted_at FROM alert_state").toArray()[0];
    await this.armRecoveryCheck(at);
    if (!sustained) return { alerted: false };
    if (state && at - state.last_alerted_at < REALERT_INTERVAL_MS) return { alerted: false };
    const statuses = sql
      .exec<{ upstream_status: number | null; provider: string; count: number }>(
        "SELECT upstream_status, provider, COUNT(*) AS count FROM failures WHERE at >= ? GROUP BY upstream_status, provider ORDER BY count DESC",
        at - WINDOW_MS,
      )
      .toArray()
      .map((row) => `${row.count}× ${row.provider} ${row.upstream_status ?? "no connection"}`)
      .join(", ");
    sql.exec(
      `INSERT INTO alert_state (singleton, model, first_alerted_at, last_alerted_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET last_alerted_at = excluded.last_alerted_at`,
      event.displayName,
      at,
      at,
    );
    const still = state !== undefined;
    const injected = window.injected ?? 0;
    console.error(
      JSON.stringify({
        event: "managed_route_alert",
        state: still ? "still_unavailable" : "unavailable",
        model: event.model,
        failures: window.count,
        spanMs: span,
        injected,
      }),
    );
    await this.deliver({
      kind: "managed_route_unavailable",
      subject: still
        ? `${event.displayName} is still unavailable on Stella`
        : `${event.displayName} is unavailable on Stella`,
      text: [
        `${window.count} requests for ${event.displayName} (${event.model}) found no provider that would serve them in the last ${Math.round(WINDOW_MS / MINUTE_MS)} minutes, over ${Math.round(span / MINUTE_MS)} minutes${still ? `; the first alert was at ${iso(state.first_alerted_at)}` : ""}. Users on it get "${event.displayName} is unavailable right now" and are not charged.`,
        `What the providers answered: ${statuses}.`,
        ...(injected > 0 ? [`${injected} of these were injected by a test account's upstream fault switches.`] : []),
        `Look closer: node scripts/worker-logs.mjs --worker <model gateway worker> --search "managed_route_unavailable". Fix by adding or reordering hosts in MANAGED_MODEL_OPENROUTER_ROUTING / MANAGED_MODEL_FALLBACKS (packages/model-catalog/model.ts). Another mail follows when it has served again for ${Math.round(RECOVERY_QUIET_MS / MINUTE_MS)} minutes.`,
      ].join("\n\n"),
    });
    return { alerted: true };
  }

  override async alarm(): Promise<void> {
    const sql = this.ctx.storage.sql;
    const state = sql.exec<AlertRow>("SELECT model, first_alerted_at, last_alerted_at FROM alert_state").toArray()[0];
    if (!state) return;
    const last = sql.exec<{ last_at: number | null }>("SELECT MAX(at) AS last_at FROM failures").one().last_at ?? 0;
    const now = Date.now();
    if (now - last < RECOVERY_QUIET_MS) {
      await this.ctx.storage.setAlarm(last + RECOVERY_QUIET_MS);
      return;
    }
    sql.exec("DELETE FROM alert_state");
    console.info(JSON.stringify({ event: "managed_route_recovered", model: state.model, lastFailureAt: last }));
    await this.deliver({
      kind: "managed_route_recovered",
      subject: `${state.model} is answering again on Stella`,
      text: `No request for ${state.model} has failed for want of a provider since ${iso(last)} (first alert ${iso(state.first_alerted_at)}).`,
    });
  }

  private async armRecoveryCheck(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    const due = at + RECOVERY_QUIET_MS;
    if (current === null || current < due) await this.ctx.storage.setAlarm(due);
  }

  private async deliver(alert: { kind: string; subject: string; text: string }): Promise<void> {
    await Promise.all([
      postAlert(this.env, `${alert.subject}\n\n${alert.text}`),
      billingControl(this.env)
        .operatorAlert(alert)
        .then((result) => {
          if (!result.sent) console.error(`[model-gateway] operator alert not mailed: no alerts inbox kind=${alert.kind}`);
        })
        .catch((error: unknown) => {
          console.error(
            `[model-gateway] operator alert failed kind=${alert.kind}: ${error instanceof Error ? error.message : "unknown"}`,
          );
        }),
    ]);
  }
}

/** Reports a request no provider could serve; never fails or delays the request it came from. */
export const reportRouteUnavailable = (
  env: Pick<Env, "MANAGED_ROUTE_HEALTH">,
  waitUntil: (work: Promise<unknown>) => void,
  event: RouteUnavailable,
): void => {
  waitUntil(
    env.MANAGED_ROUTE_HEALTH.get(env.MANAGED_ROUTE_HEALTH.idFromName(event.model))
      .recordUnavailable(event)
      .catch((error: unknown) => {
        console.error(
          `[model-gateway] route health report failed model=${event.model}: ${error instanceof Error ? error.message : "unknown"}`,
        );
      }),
  );
};
