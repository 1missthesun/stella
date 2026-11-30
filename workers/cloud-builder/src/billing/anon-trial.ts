import {
  ANON_TRIAL_BUDGET_USD,
  ANON_TRIAL_CAPABILITY_PATH,
  ANON_TRIAL_CAPABILITY_TTL_MS,
  ANON_TRIAL_DEVICE_OWNER,
  ANON_TRIAL_LIFETIME_MS,
  ANON_TRIAL_MAX_REQUESTS,
  ANON_TRIAL_NEW_PER_IP_PER_DAY,
  ANON_TRIAL_SIGN_IN_MESSAGE,
  ANON_TRIAL_SPEND_ALERT_USD,
  ANON_TRIAL_SUBJECT_PREFIX,
  anonTrialJti,
  type AnonTrialRefusal,
  type AnonTrialRefusalBody,
} from "@stella/contracts/anon-trial";
import type { GatewaySessionCapabilityResponse } from "@stella/contracts/gateway/api";
import { GATEWAY_CAPABILITY_ISSUERS } from "@stella/contracts/gateway/capability";
import { isDpopAlgorithm, verifyDeviceKeyProof } from "@stella/contracts/gateway/dpop";
import { signCapability } from "@stella/contracts/gateway/jwt";
import type { GatewayUsageBatchResult, GatewayUsageEvent } from "@stella/contracts/gateway/usage";
import { dollarsToMicroCents } from "@stella/model-catalog/pricing";
import { classifyNetwork } from "../../../shared/network-class.js";
import { sendEmail } from "../auth/config.js";
import { capabilitySigningKey } from "../capability-signer.js";
import { clientIp, rateKeyForIp } from "../http/client-ip.js";
import { ownerModeEnabled } from "../selfhost/owner-mode.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const BUDGET_MICRO_CENTS = dollarsToMicroCents(ANON_TRIAL_BUDGET_USD);
const ALERT_MICRO_CENTS = dollarsToMicroCents(ANON_TRIAL_SPEND_ALERT_USD);
/** Less than this left can't pay for another request, so the trial is over. */
const FINISHED_BELOW_MICRO_CENTS = dollarsToMicroCents(0.002);
const USAGE_KEEP_MS = 60 * DAY_MS;
const ALERT_MAX_ATTEMPTS = 8;
const EMAIL_SHAPE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

type TrialRow = {
  device_key_hash: string;
  started_at: number;
  expires_at: number;
  spent_micro_cents: number;
  requests: number;
};

type TotalsRow = {
  provider_cost_micro_cents: number;
  trials: number;
  alerted_at: number | null;
  alert_attempts: number;
};

const envValue = (env: Cloudflare.Env, name: string): string | undefined => {
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

/** The kill switch: `STELLA_ANON_TRIAL=off` (a var or secret) stops new and running trials. Self-hosted backends never offer them. */
export const anonTrialEnabled = (env: Cloudflare.Env): boolean => {
  const value = envValue(env, "STELLA_ANON_TRIAL")?.toLowerCase();
  return value !== "off" && value !== "0" && value !== "false" && !ownerModeEnabled(env) && Boolean(env.DB);
};

const alertInbox = (env: Cloudflare.Env): string | null => {
  const value = envValue(env, "STELLA_ALERTS_TO") ?? envValue(env, "STELLA_FEEDBACK_TO");
  return value && EMAIL_SHAPE.test(value) ? value : null;
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const refuse = (reason: AnonTrialRefusal): Response => {
  const body: AnonTrialRefusalBody = {
    error: { code: "sign_in_required", reason, message: ANON_TRIAL_SIGN_IN_MESSAGE },
  };
  return json(403, body);
};

const badRequest = (code: "bad_request" | "dpop_invalid"): Response =>
  json(400, { error: { code, message: code === "dpop_invalid" ? "The device key proof is invalid." : "Bad request." } });

const hashIp = async (env: Cloudflare.Env, ip: string): Promise<string> => {
  const secret = envValue(env, "BETTER_AUTH_SECRET") ?? "stella-anon-trial";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`anon-trial-ip:${rateKeyForIp(ip)}`));
  return Array.from(new Uint8Array(mac).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const readTrial = async (db: D1Database, deviceKeyHash: string): Promise<TrialRow | null> =>
  await db
    .prepare(
      "SELECT device_key_hash, started_at, expires_at, spent_micro_cents, requests FROM anon_trials WHERE device_key_hash = ?",
    )
    .bind(deviceKeyHash)
    .first<TrialRow>();

const finished = (row: TrialRow, now: number): boolean =>
  row.expires_at <= now ||
  row.requests >= ANON_TRIAL_MAX_REQUESTS ||
  BUDGET_MICRO_CENTS - row.spent_micro_cents < FINISHED_BELOW_MICRO_CENTS;

const startTrial = async (
  env: Cloudflare.Env,
  db: D1Database,
  args: { deviceKeyHash: string; request: Request; now: number },
): Promise<TrialRow | AnonTrialRefusal> => {
  const networkClass = await classifyNetwork(args.request, env.ASN_POLICY);
  if (networkClass === "hosting") return "unavailable";
  const ipHash = await hashIp(env, clientIp(args.request));
  const recent = await db
    .prepare("SELECT COUNT(*) AS n FROM anon_trials WHERE ip_hash = ? AND started_at > ?")
    .bind(ipHash, args.now - DAY_MS)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= ANON_TRIAL_NEW_PER_IP_PER_DAY) return "unavailable";
  const inserted = await db
    .prepare(
      `INSERT INTO anon_trials (device_key_hash, started_at, expires_at, ip_hash, network_class)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(device_key_hash) DO NOTHING`,
    )
    .bind(args.deviceKeyHash, args.now, args.now + ANON_TRIAL_LIFETIME_MS, ipHash, networkClass)
    .run();
  if (inserted.meta.changes > 0) {
    await db.prepare("UPDATE anon_trial_totals SET trials = trials + 1 WHERE id = 1").run();
    console.log(JSON.stringify({ event: "anon_trial_started", networkClass }));
  }
  return (await readTrial(db, args.deviceKeyHash)) ?? "unavailable";
};

/**
 * `POST /api/stella/trial/capability`: a gateway session capability for a
 * signed-out device. Every exchange for one trial names the same jti, so the
 * gateway's ledger for it carries spend and requests across exchanges; when
 * that ledger lapses, the next one starts from what usage reported here.
 */
export async function handleAnonTrialCapabilityRoute(
  request: Request,
  env: Cloudflare.Env,
): Promise<Response | null> {
  if (new URL(request.url).pathname !== ANON_TRIAL_CAPABILITY_PATH) return null;
  if (request.method !== "POST") return json(405, { error: { code: "bad_request", message: "Method not allowed." } });
  if (!anonTrialEnabled(env) || !env.DB) return refuse("off");

  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return badRequest("bad_request");
    body = parsed as Record<string, unknown>;
  } catch {
    return badRequest("bad_request");
  }
  const proof = body.deviceKey as Record<string, unknown> | undefined;
  if (
    !proof ||
    typeof proof !== "object" ||
    typeof proof.alg !== "string" ||
    !isDpopAlgorithm(proof.alg) ||
    typeof proof.publicKey !== "string" ||
    proof.publicKey.length > 128 ||
    typeof proof.signature !== "string" ||
    proof.signature.length > 256 ||
    typeof proof.timestamp !== "number"
  ) {
    return badRequest("dpop_invalid");
  }
  const now = Date.now();
  const verified = await verifyDeviceKeyProof({
    proof: { alg: proof.alg, publicKey: proof.publicKey, signature: proof.signature, timestamp: proof.timestamp },
    ownerId: ANON_TRIAL_DEVICE_OWNER,
    gatewayOrigin: new URL(env.MODEL_GATEWAY_URL).origin,
    now,
  });
  if (!verified.ok) return badRequest("dpop_invalid");

  const db = env.DB;
  try {
    const existing = await readTrial(db, verified.deviceKeyHash);
    const trial = existing ?? (await startTrial(env, db, { deviceKeyHash: verified.deviceKeyHash, request, now }));
    if (typeof trial === "string") return refuse(trial);
    if (finished(trial, now)) return refuse("finished");

    const budgetMicroCents = Math.max(0, BUDGET_MICRO_CENTS - trial.spent_micro_cents);
    const maxRequests = Math.max(1, ANON_TRIAL_MAX_REQUESTS - trial.requests);
    const signed = await signCapability(
      {
        iss: GATEWAY_CAPABILITY_ISSUERS.cloudBuilder,
        sub: `${ANON_TRIAL_SUBJECT_PREFIX}${verified.deviceKeyHash}`,
        jti: anonTrialJti(verified.deviceKeyHash, trial.started_at),
        gen: "trial",
        dpk: verified.deviceKeyHash,
        kind: "session",
        audience: "free",
        budgetMicroCents,
        maxRequests,
      },
      await capabilitySigningKey(env),
      { ttlMs: ANON_TRIAL_CAPABILITY_TTL_MS, now },
    );
    const response: GatewaySessionCapabilityResponse = {
      capability: signed.token,
      expiresAt: Math.min(signed.claims.exp * 1000, trial.expires_at),
      audience: "free",
      budgetMicroCents,
      maxRequests,
      identityLevel: 0,
    };
    return json(200, response);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "anon_trial_capability_failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return json(503, { error: { code: "internal", message: "Trials are temporarily unavailable." } });
  }
}

const usageId = (event: GatewayUsageEvent): string =>
  `${event.capabilityId}:${event.requestId}:${Math.max(1, Math.floor(event.attempt ?? 1))}`;

const microCents = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;

const formatUsd = (micro: number): string => `$${(micro / dollarsToMicroCents(1)).toFixed(2)}`;

const sendSpendAlert = async (env: Cloudflare.Env, totals: TotalsRow): Promise<void> => {
  const to = alertInbox(env);
  const stage = envValue(env, "STELLA_STAGE") ?? envValue(env, "ENVIRONMENT") ?? "";
  const prefix = stage && stage !== "production" ? `[${stage}] ` : "";
  const spent = formatUsd(totals.provider_cost_micro_cents);
  const subject = `${prefix}Stella's signed-out trials have cost ${spent}`;
  const text = [
    `Signed-out first chats on Stella's model have now cost ${spent} in total, across ${totals.trials} installs.`,
    `This is the one alert for passing ${formatUsd(ALERT_MICRO_CENTS)}; there is no cap, so trials keep running.`,
    `To turn trials off: set STELLA_ANON_TRIAL=off on cloud-builder (e.g. \`echo off | npx wrangler secret put STELLA_ANON_TRIAL --env production\`).`,
  ].join("\n\n");
  if (!to) throw new Error("No alert inbox is configured (STELLA_ALERTS_TO or STELLA_FEEDBACK_TO).");
  const html = text
    .split("\n\n")
    .map((line) => `<p>${line.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</p>`)
    .join("");
  await sendEmail(env, { to, subject, text, html });
};

/** Claims the one alert atomically; a failed send gives the claim back for the next usage batch. */
const alertIfCrossed = async (env: Cloudflare.Env, db: D1Database, now: number): Promise<void> => {
  const claimed = await db
    .prepare(
      `UPDATE anon_trial_totals SET alerted_at = ?, alert_attempts = alert_attempts + 1
       WHERE id = 1 AND alerted_at IS NULL AND provider_cost_micro_cents >= ? AND alert_attempts < ?
       RETURNING provider_cost_micro_cents, trials, alerted_at, alert_attempts`,
    )
    .bind(now, ALERT_MICRO_CENTS, ALERT_MAX_ATTEMPTS)
    .first<TotalsRow>();
  if (!claimed) return;
  try {
    await sendSpendAlert(env, claimed);
    console.log(
      JSON.stringify({
        event: "anon_trial_spend_alert_sent",
        providerCostMicroCents: claimed.provider_cost_micro_cents,
        trials: claimed.trials,
      }),
    );
  } catch (error) {
    await db.prepare("UPDATE anon_trial_totals SET alerted_at = NULL WHERE id = 1").run().catch(() => undefined);
    console.error(
      JSON.stringify({
        event: "anon_trial_spend_alert_failed",
        attempt: claimed.alert_attempts,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
};

/** Usage the gateway reports for trial capabilities; it never reaches an OwnerGate. */
export const ingestAnonTrialUsage = async (
  env: Cloudflare.Env,
  events: readonly GatewayUsageEvent[],
): Promise<GatewayUsageBatchResult> => {
  const result: GatewayUsageBatchResult = { accepted: [], duplicate: [], rejected: [] };
  const db = env.DB;
  if (!db) throw new Error("The DB binding is missing.");
  const now = Date.now();
  for (const event of events) {
    const deviceKeyHash = event.ownerId.slice(ANON_TRIAL_SUBJECT_PREFIX.length);
    const charged = event.billable ? microCents(event.chargedMicroCents) : 0;
    const providerCost = event.billable
      ? microCents(event.providerCostMicroCents ?? event.usage.costMicroCents ?? event.chargedMicroCents)
      : 0;
    const counted = event.outcome === "succeeded" || charged > 0 ? 1 : 0;
    const [inserted] = await db.batch([
      db
        .prepare(
          `INSERT INTO anon_trial_usage (id, device_key_hash, charged_micro_cents, provider_cost_micro_cents, model, created_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
        )
        .bind(usageId(event), deviceKeyHash, charged, providerCost, event.resolvedModel || event.requestedModel, now),
      db
        .prepare(
          `UPDATE anon_trials SET spent_micro_cents = spent_micro_cents + ?, requests = requests + ?, last_used_at = ?
           WHERE device_key_hash = ? AND changes() > 0`,
        )
        .bind(charged, counted, now, deviceKeyHash),
      db
        .prepare(
          "UPDATE anon_trial_totals SET provider_cost_micro_cents = provider_cost_micro_cents + ? WHERE id = 1 AND changes() > 0",
        )
        .bind(providerCost),
    ]);
    if ((inserted?.meta.changes ?? 0) > 0) result.accepted.push(event.requestId);
    else result.duplicate.push(event.requestId);
  }
  if (result.accepted.length > 0) await alertIfCrossed(env, db, now);
  return result;
};

/** Daily: old per-request rows only guard against duplicate deliveries, so they go after 60 days. */
export const pruneAnonTrialUsage = async (env: Cloudflare.Env, now = Date.now()): Promise<void> => {
  if (!env.DB) return;
  await env.DB.prepare("DELETE FROM anon_trial_usage WHERE created_at < ?").bind(now - USAGE_KEEP_MS).run();
};

export const anonTrialStatus = async (
  env: Cloudflare.Env,
): Promise<{
  enabled: boolean;
  trials: number;
  providerCostUsd: number;
  alertUsd: number;
  alertedAt: number | null;
  last24h: { started: number; finished: number };
}> => {
  const db = env.DB;
  if (!db) throw new Error("The DB binding is missing.");
  const now = Date.now();
  const [totals, started, done] = await Promise.all([
    db
      .prepare("SELECT provider_cost_micro_cents, trials, alerted_at, alert_attempts FROM anon_trial_totals WHERE id = 1")
      .first<TotalsRow>(),
    db.prepare("SELECT COUNT(*) AS n FROM anon_trials WHERE started_at > ?").bind(now - DAY_MS).first<{ n: number }>(),
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM anon_trials WHERE last_used_at > ? AND (requests >= ? OR spent_micro_cents > ?)",
      )
      .bind(now - DAY_MS, ANON_TRIAL_MAX_REQUESTS, BUDGET_MICRO_CENTS - FINISHED_BELOW_MICRO_CENTS)
      .first<{ n: number }>(),
  ]);
  return {
    enabled: anonTrialEnabled(env),
    trials: totals?.trials ?? 0,
    providerCostUsd: (totals?.provider_cost_micro_cents ?? 0) / dollarsToMicroCents(1),
    alertUsd: ANON_TRIAL_SPEND_ALERT_USD,
    alertedAt: totals?.alerted_at ?? null,
    last24h: { started: started?.n ?? 0, finished: done?.n ?? 0 },
  };
};
