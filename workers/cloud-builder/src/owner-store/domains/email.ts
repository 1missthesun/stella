import {
  EMAIL_PUSH_KIND,
  type EmailCalls,
  type EmailPageState,
  type EmailPushData,
  type EmailRule,
  type EmailRuleKind,
} from "@stella/contracts/backend/email";
import {
  applyEmailPageUpdate,
  describeEmailPage,
  EMAIL_PAGE_SECTIONS,
  readEmailPage,
  type EmailPage,
  type EmailPageItem,
  type EmailPageUpdate,
} from "@stella/contracts/email-page";
import type { OwnerSnapshot } from "@stella/contracts/turn-plane/owner-snapshot";
import { emailFeatureOnFor } from "@stella/contracts/email-feature";
import { GoogleApiError, gmailFetcher, runGoogleAction, type Fetcher } from "../../integrations/google.js";
import {
  addressesIn,
  parseAddress,
  gmailDeleteDraft,
  gmailGetDraft,
  gmailHistoryPage,
  gmailListMessageIds,
  gmailProfile,
  gmailReadMail,
  gmailReadThread,
  gmailSearch,
  gmailSendDraft,
  gmailSentPeople,
  gmailSetThreadInbox,
  gmailStopWatch,
  gmailWatch,
  GmailPageTokenRejected,
  historyIdAfter,
  type GmailMail,
} from "../../integrations/gmail-mail.js";
import {
  DECISION_INPUT_USD_PER_M,
  DecisionRefused,
  WAKE_THRESHOLD,
  checkWake,
  type SorterAccess,
  type WakeInput,
} from "../../integrations/email-sorter.js";
import { sha256Hex } from "../../hash.js";
import { ScheduledTurnError } from "../scheduled-turn.js";
import { boolean, empty, json, object } from "../args.js";
import { RpcError } from "../errors.js";
import { enforceOwnerRateLimit } from "../rate-limit.js";
import type { InternalDef, JobDef, OwnerContext, OwnerDbReader, OwnerDomain, OwnerViewContext } from "../registry.js";
import { readMainConversationId } from "./conversations.js";
import { livePushTokens, resolveCurrentDeviceId, sendPushTickets } from "./devices.js";
import {
  FAKE_GMAIL_DOMAIN,
  FAKE_GMAIL_MIGRATION,
  addFakeGmailInbox,
  fakeGmailEnabled,
  fakeGmailFetcher,
  fakeGmailInboxes,
  fakeGmailList,
  removeFakeGmailInbox,
} from "./fake-gmail.js";
import {
  forgetStellaGoogleAccountsForTest,
  stellaGmailTokens,
  stellaGoogleAccounts,
  stellaGoogleAvailable,
} from "./google-accounts.js";
import { ownerZone } from "./schedules.js";
import { ownerModeEnabled } from "../../selfhost/owner-mode.js";

const SYNC_JOB = "email.sync";
const TICK_JOB = "email.tick";
const READ_JOB = "email.read";
const WAKE_JOB = "email.wake";
const GATE_JOB = "email.gate";
const PUSH_JOB = "email.push";
const DRAFTS_JOB = "email.drafts";
const RETIRED_JOBS = ["email.summary", "email.summary:now", "email.note", "email.lead", "email.later"];

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const TICK_LIVE_MS = 30 * MIN;
const TICK_POLL_MS = 3 * MIN;
const WATCH_RENEW_MS = DAY;
const MAX_PER_SYNC = 25;
const BACKFILL_MAX = 30;
const MAIL_RETENTION_MS = 14 * DAY;
const SNIPPET_CHARS = 320;
const WAKE_DEBOUNCE_MS = 20_000;
const HISTORY_PAGES_PER_RUN = 5;
const RESYNC_PAGES_PER_RUN = 3;
const RESYNC_QUERY = "newer_than:2d (in:inbox OR in:sent)";
const BACKFILL_QUERY = "in:inbox newer_than:1d";
const QUEUE_LEASE_MS = 5 * MIN;
const QUEUE_MAX_ATTEMPTS = 5;
const SYNC_RETRY_MS = MIN;
const GATE_LEASE_MS = 2 * MIN;
const GATE_FRESH_MS = 2 * HOUR;
const GATE_RETRY_MS = [MIN, 4 * MIN, 15 * MIN] as const;
const WAKE_RETRY_MS = [30_000, 2 * MIN, 8 * MIN, 30 * MIN] as const;
const PUSH_RETRY_MS = [30_000, 2 * MIN, 8 * MIN, 30 * MIN] as const;
const DRAFT_DELETE_ATTEMPTS = 3;
const DRAFT_TOMBSTONE_MS = 14 * DAY;
const SEND_LEASE_MS = 2 * MIN;
const SEND_KEEP_MS = 30 * DAY;

const READ_HOURS = { free: [9], paid: [8, 13, 18] } as const;
const WAKES_PER_DAY = { free: 2, paid: 6 } as const;
const QUIET_FROM_HOUR = 22;
const QUIET_UNTIL_HOUR = 7;

const INBOX_THREADS_SHOWN = 120;
const BULK_FOLD = 3;
const THREAD_TEXT_CHARS = 14_000;
const MESSAGE_TEXT_CHARS = 5_000;
const SEARCH_PER_ACCOUNT = 15;
const SEARCH_SHOWN = 25;
const RULES_MAX = 60;

const CAPS = {
  free: { perDay: 40, usdPerMonth: 0.01 },
  paid: { perDay: 600, usdPerMonth: 2 },
} as const;
const OWN_KEY_PER_DAY = 600;
const OWN_KEY_RETRY_MS = HOUR;

export const EMAIL_MIGRATION = {
  id: "email.1-init",
  statements: [
    `CREATE TABLE email_state (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       enabled INTEGER NOT NULL,
       note TEXT NOT NULL DEFAULT '',
       corrections_since_note INTEGER NOT NULL DEFAULT 0,
       last_summary_at INTEGER,
       summary_day TEXT,
       summaries_today INTEGER NOT NULL DEFAULT 0,
       urgent_day TEXT,
       urgent_today INTEGER NOT NULL DEFAULT 0,
       month TEXT,
       month_sorted INTEGER NOT NULL DEFAULT 0,
       month_tokens INTEGER NOT NULL DEFAULT 0,
       month_line_usd REAL NOT NULL DEFAULT 0,
       sort_day TEXT,
       sorted_today INTEGER NOT NULL DEFAULT 0,
       plan TEXT,
       updated_at INTEGER NOT NULL
     )`,
    `CREATE TABLE email_accounts (
       email TEXT PRIMARY KEY,
       history_id TEXT,
       watch_expires_at INTEGER,
       last_sync_at INTEGER,
       last_error TEXT,
       people_at INTEGER,
       created_at INTEGER NOT NULL
     )`,
    `CREATE TABLE email_items (
       item_id TEXT PRIMARY KEY,
       account TEXT NOT NULL,
       message_id TEXT NOT NULL,
       thread_id TEXT NOT NULL,
       from_name TEXT NOT NULL,
       from_address TEXT NOT NULL,
       subject TEXT NOT NULL,
       excerpt TEXT,
       bucket TEXT NOT NULL,
       first_bucket TEXT NOT NULL,
       urgent_p REAL NOT NULL DEFAULT 0,
       reason TEXT NOT NULL,
       rule_id TEXT,
       sorted_by TEXT NOT NULL,
       tokens INTEGER NOT NULL DEFAULT 0,
       received_at INTEGER NOT NULL,
       sorted_at INTEGER NOT NULL,
       state TEXT NOT NULL,
       line TEXT,
       corrected INTEGER NOT NULL DEFAULT 0,
       card_id TEXT,
       UNIQUE (account, message_id)
     )`,
    "CREATE INDEX email_items_by_state ON email_items (state, sorted_at)",
    `CREATE TABLE email_people (
       address TEXT PRIMARY KEY,
       sent_count INTEGER NOT NULL,
       last_at INTEGER NOT NULL
     )`,
    `CREATE TABLE email_rules (
       rule_id TEXT PRIMARY KEY,
       text TEXT NOT NULL,
       match_text TEXT NOT NULL,
       action TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       fired_count INTEGER NOT NULL DEFAULT 0,
       last_fired_at INTEGER
     )`,
    `CREATE TABLE email_senders (
       address TEXT PRIMARY KEY,
       bucket TEXT NOT NULL,
       corrections INTEGER NOT NULL DEFAULT 0,
       updated_at INTEGER NOT NULL
     )`,
    `CREATE TABLE email_corrections (
       correction_id INTEGER PRIMARY KEY AUTOINCREMENT,
       from_label TEXT NOT NULL,
       subject TEXT NOT NULL,
       was TEXT NOT NULL,
       now TEXT NOT NULL,
       at INTEGER NOT NULL
     )`,
  ],
};

export const EMAIL_DIGESTS_MIGRATION = {
  id: "email.2-digests",
  statements: [
    `CREATE TABLE email_briefings (
       digest_id TEXT PRIMARY KEY,
       kind TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       rule_text TEXT,
       item_ids TEXT
     )`,
    "CREATE INDEX email_briefings_by_time ON email_briefings (created_at)",
    "ALTER TABLE email_items ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
    "CREATE INDEX email_items_by_card ON email_items (card_id)",
    `INSERT OR IGNORE INTO email_briefings (digest_id, kind, created_at)
     SELECT card_id,
            CASE WHEN COUNT(*) > 1 OR SUM(state = 'summarized') > 0 THEN 'summary'
                 WHEN MAX(rule_id) IS NOT NULL THEN 'rule'
                 ELSE 'urgent' END,
            MAX(sorted_at)
       FROM email_items WHERE card_id IS NOT NULL GROUP BY card_id`,
  ],
};

export const EMAIL_BRIEF_MIGRATION = {
  id: "email.3-brief",
  statements: ["ALTER TABLE email_briefings ADD COLUMN brief TEXT"],
};

export const EMAIL_BRIEFINGS_MIGRATION = {
  id: "email.4-briefings",
  statements: [
    `CREATE TABLE IF NOT EXISTS email_briefings (
       digest_id TEXT PRIMARY KEY,
       kind TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       rule_text TEXT,
       item_ids TEXT,
       brief TEXT
     )`,
    "CREATE INDEX IF NOT EXISTS email_briefings_by_time ON email_briefings (created_at)",
    `INSERT OR IGNORE INTO email_briefings (digest_id, kind, created_at)
     SELECT card_id,
            CASE WHEN COUNT(*) > 1 OR SUM(state = 'summarized') > 0 THEN 'summary'
                 WHEN MAX(rule_id) IS NOT NULL THEN 'rule'
                 ELSE 'urgent' END,
            MAX(sorted_at)
       FROM email_items WHERE card_id IS NOT NULL GROUP BY card_id`,
  ],
};

export const EMAIL_OWN_KEY_MIGRATION = {
  id: "email.6-own-key",
  statements: [
    "ALTER TABLE email_state ADD COLUMN month_own_usd REAL NOT NULL DEFAULT 0",
    "ALTER TABLE email_state ADD COLUMN own_key_refused_at INTEGER",
    "ALTER TABLE email_state ADD COLUMN own_key_error TEXT",
  ],
};

export const EMAIL_TODAY_MIGRATION = {
  id: "email.5-today",
  statements: [
    `CREATE TABLE email_matters (
       matter_id TEXT PRIMARY KEY,
       briefing_id TEXT,
       announced_in TEXT,
       kind TEXT NOT NULL,
       tone TEXT NOT NULL,
       headline TEXT NOT NULL,
       wants TEXT NOT NULL,
       points TEXT,
       item_ids TEXT NOT NULL,
       thread_ids TEXT NOT NULL,
       account TEXT NOT NULL,
       from_name TEXT NOT NULL,
       from_address TEXT NOT NULL,
       subject TEXT NOT NULL,
       thread_id TEXT NOT NULL,
       message_id TEXT NOT NULL,
       received_at INTEGER NOT NULL,
       rule_text TEXT,
       prepared TEXT,
       later_at INTEGER NOT NULL,
       later_why TEXT,
       status TEXT NOT NULL,
       snooze_until INTEGER,
       returned_at INTEGER,
       settled_at INTEGER,
       settled_how TEXT,
       arrived_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL
     )`,
    "CREATE INDEX email_matters_by_status ON email_matters (status, arrived_at)",
    `CREATE TABLE email_log (
       log_id INTEGER PRIMARY KEY AUTOINCREMENT,
       at INTEGER NOT NULL,
       kind TEXT NOT NULL,
       who TEXT,
       subject TEXT,
       count INTEGER,
       until_at INTEGER,
       matter_id TEXT
     )`,
    "CREATE INDEX email_log_by_time ON email_log (at)",
    "ALTER TABLE email_items ADD COLUMN matter_id TEXT",
    "ALTER TABLE email_items ADD COLUMN unsubscribe TEXT",
    "ALTER TABLE email_items ADD COLUMN cleared INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE email_state ADD COLUMN today_lead TEXT",
    "ALTER TABLE email_state ADD COLUMN lead_ids TEXT",
    "ALTER TABLE email_state ADD COLUMN voice TEXT",
    "ALTER TABLE email_state ADD COLUMN last_fold_at INTEGER",
    "ALTER TABLE email_senders ADD COLUMN unsubscribed_at INTEGER",
    "ALTER TABLE email_briefings ADD COLUMN matter_ids TEXT",
  ],
};

export const EMAIL_STELLA_MIGRATION = {
  id: "email.7-stella",
  statements: [
    `CREATE TABLE email_mail (
       mail_id TEXT PRIMARY KEY,
       account TEXT NOT NULL,
       message_id TEXT NOT NULL,
       thread_id TEXT NOT NULL,
       direction TEXT NOT NULL,
       from_name TEXT NOT NULL,
       from_address TEXT NOT NULL,
       to_line TEXT NOT NULL,
       cc_line TEXT NOT NULL,
       subject TEXT NOT NULL,
       snippet TEXT NOT NULL,
       bulk INTEGER NOT NULL DEFAULT 0,
       attachments TEXT,
       received_at INTEGER NOT NULL,
       arrived_at INTEGER NOT NULL,
       urgent_p REAL,
       rule_id TEXT,
       woke INTEGER NOT NULL DEFAULT 0,
       read_at INTEGER,
       UNIQUE (account, message_id)
     )`,
    "CREATE INDEX email_mail_unread ON email_mail (read_at, received_at)",
    `CREATE TABLE email_page (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       json TEXT NOT NULL,
       updated_at INTEGER NOT NULL
     )`,
    "ALTER TABLE email_state ADD COLUMN next_read_at INTEGER",
    "ALTER TABLE email_state ADD COLUMN wake_day TEXT",
    "ALTER TABLE email_state ADD COLUMN wakes_today INTEGER NOT NULL DEFAULT 0",
  ],
};

export const EMAIL_TOLD_MIGRATION = {
  id: "email.8-told-digest",
  statements: ["ALTER TABLE email_state ADD COLUMN told_digest TEXT"],
};

// The first email digest's tables; its read-only stand-in domain is gone.
export const EMAIL_DROP_OLD_DIGEST_MIGRATION = {
  id: "email.9-drop-old-digest",
  statements: [
    "DROP TABLE IF EXISTS email_digests",
    "DROP TABLE IF EXISTS email_digest_state",
    "DROP TABLE IF EXISTS email_digest_seen",
  ],
};

export const EMAIL_RELIABILITY_MIGRATION = {
  id: "email.10-reliability",
  statements: [
    "ALTER TABLE email_state ADD COLUMN generation INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE email_state ADD COLUMN page_read_at INTEGER",
    "ALTER TABLE email_accounts ADD COLUMN history_page_token TEXT",
    "ALTER TABLE email_accounts ADD COLUMN resync_state TEXT",
    "ALTER TABLE email_accounts ADD COLUMN resync_baseline TEXT",
    "ALTER TABLE email_accounts ADD COLUMN resync_page_token TEXT",
    `CREATE TABLE email_sync_queue (
       account TEXT NOT NULL,
       message_id TEXT NOT NULL,
       source TEXT NOT NULL,
       discovered_at INTEGER NOT NULL,
       attempts INTEGER NOT NULL DEFAULT 0,
       lease_until INTEGER,
       PRIMARY KEY (account, message_id)
     )`,
    "CREATE INDEX email_sync_queue_order ON email_sync_queue (account, discovered_at)",
    "ALTER TABLE email_mail ADD COLUMN gate TEXT",
    "ALTER TABLE email_mail ADD COLUMN gate_attempts INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE email_mail ADD COLUMN gate_next_at INTEGER",
    "ALTER TABLE email_mail ADD COLUMN wake_id TEXT",
    "CREATE INDEX email_mail_gate ON email_mail (gate, gate_next_at)",
    `CREATE TABLE email_gate_claims (
       account TEXT NOT NULL,
       message_id TEXT NOT NULL,
       est_tokens INTEGER NOT NULL,
       lease_until INTEGER NOT NULL,
       PRIMARY KEY (account, message_id)
     )`,
    `CREATE TABLE email_wakes (
       wake_id TEXT PRIMARY KEY,
       client_msg_id TEXT NOT NULL,
       rule_ids TEXT NOT NULL,
       wake_day TEXT NOT NULL,
       attempts INTEGER NOT NULL DEFAULT 0,
       next_at INTEGER NOT NULL,
       created_at INTEGER NOT NULL
     )`,
    `CREATE TABLE email_push_outbox (
       push_id TEXT PRIMARY KEY,
       item_id TEXT NOT NULL,
       title TEXT NOT NULL,
       body TEXT NOT NULL,
       accepted TEXT NOT NULL DEFAULT '[]',
       state TEXT NOT NULL,
       attempts INTEGER NOT NULL DEFAULT 0,
       next_at INTEGER NOT NULL,
       created_at INTEGER NOT NULL,
       updated_at INTEGER NOT NULL
     )`,
    "CREATE INDEX email_push_outbox_due ON email_push_outbox (state, next_at)",
    `CREATE TABLE email_draft_cleanup (
       account TEXT NOT NULL,
       draft_id TEXT NOT NULL,
       state TEXT NOT NULL,
       attempts INTEGER NOT NULL DEFAULT 0,
       updated_at INTEGER NOT NULL,
       PRIMARY KEY (account, draft_id)
     )`,
    `CREATE TABLE email_drafts (
       account TEXT NOT NULL,
       draft_id TEXT NOT NULL,
       message_id TEXT NOT NULL,
       body_hash TEXT NOT NULL,
       created_at INTEGER NOT NULL,
       PRIMARY KEY (account, draft_id)
     )`,
    `CREATE TABLE email_sends (
       intent_id TEXT PRIMARY KEY,
       account TEXT NOT NULL,
       message_id TEXT NOT NULL,
       draft_id TEXT,
       state TEXT NOT NULL,
       started_at INTEGER NOT NULL,
       finished_at INTEGER,
       sent_id TEXT
     )`,
  ],
};

type StateRow = {
  enabled: number;
  note: string;
  month: string | null;
  month_sorted: number;
  month_tokens: number;
  month_line_usd: number;
  sort_day: string | null;
  sorted_today: number;
  plan: string | null;
  month_own_usd?: number;
  own_key_refused_at?: number | null;
  own_key_error?: string | null;
  next_read_at?: number | null;
  wake_day?: string | null;
  wakes_today?: number;
};

type AccountRow = {
  email: string;
  history_id: string | null;
  watch_expires_at: number | null;
  last_sync_at: number | null;
  last_error: string | null;
  people_at: number | null;
  history_page_token: string | null;
  resync_state: string | null;
  resync_baseline: string | null;
  resync_page_token: string | null;
};

type MailRow = {
  mail_id: string;
  account: string;
  message_id: string;
  thread_id: string;
  direction: "in" | "out";
  from_name: string;
  from_address: string;
  to_line: string;
  cc_line: string;
  subject: string;
  snippet: string;
  bulk: number;
  attachments: string | null;
  received_at: number;
  arrived_at: number;
  urgent_p: number | null;
  rule_id: string | null;
  woke: number;
  read_at: number | null;
  gate: string | null;
  gate_attempts: number;
  gate_next_at: number | null;
  wake_id: string | null;
};

type RuleRow = {
  rule_id: string;
  text: string;
  match_text: string;
  action: string;
  created_at: number;
  fired_count: number;
  last_fired_at: number | null;
};

type LiveAccount = { email: string; get: () => Promise<Fetcher> };

type Reader = { db: OwnerDbReader; env: unknown; now: number };

const stateOf = (db: OwnerDbReader): StateRow | null =>
  db.one<StateRow>(
    `SELECT enabled, note, month, month_sorted, month_tokens, month_line_usd, sort_day, sorted_today, plan,
            month_own_usd, own_key_refused_at, own_key_error, next_read_at, wake_day, wakes_today
       FROM email_state WHERE id = 1`,
  );

const ensureState = (ctx: OwnerContext): void => {
  ctx.db.run("INSERT INTO email_state (id, enabled, updated_at) VALUES (1, 0, ?) ON CONFLICT (id) DO NOTHING", ctx.now);
};

const enabled = (db: OwnerDbReader): boolean => stateOf(db)?.enabled === 1;

/** Turning Email off or on bumps the generation; work admitted under an older one commits nothing. */
class StaleEmailRun extends Error {
  constructor() {
    super("Email was turned off or on again while this ran.");
    this.name = "StaleEmailRun";
  }
}

type Fence = { generation: number };

const generationOf = (db: OwnerDbReader): number =>
  db.one<{ generation: number }>("SELECT generation FROM email_state WHERE id = 1")?.generation ?? 0;

const admit = (db: OwnerDbReader): Fence | null => (enabled(db) ? { generation: generationOf(db) } : null);

const holds = (db: OwnerDbReader, fence: Fence): boolean => enabled(db) && generationOf(db) === fence.generation;

const hold = (ctx: { db: OwnerDbReader }, fence: Fence): void => {
  if (!holds(ctx.db, fence)) throw new StaleEmailRun();
};

const quietlyIfStale =
  <A extends unknown[]>(run: (ctx: OwnerContext, ...args: A) => Promise<void>) =>
  async (ctx: OwnerContext, ...args: A): Promise<void> => {
    try {
      await run(ctx, ...args);
    } catch (error) {
      if (!(error instanceof StaleEmailRun)) throw error;
      log("stale_run_dropped", { owner: ctx.ownerId.slice(0, 12) });
    }
  };

const env = (ctx: OwnerContext, name: string): string =>
  String((ctx.env as unknown as Record<string, unknown>)[name] ?? "").trim();

const pushTopic = (ctx: OwnerContext): string => env(ctx, "GMAIL_PUSH_TOPIC");

const gateSwitchedOff = (ctx: OwnerContext): boolean => env(ctx, "EMAIL_SORTING_DISABLED") === "1";

const zoneOf = (ctx: { db: OwnerDbReader }, snapshot?: OwnerSnapshot): string => {
  const zone = ownerZone(ctx.db) ?? snapshot?.timeZone ?? "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
};

const localParts = (at: number, zone: string): { day: string; month: string; hour: number } => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, month: `${parts.year}-${parts.month}`, hour: Number(parts.hour) };
};

const zonedTime = (local: string, zone: string): number | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/u.exec(local.trim());
  if (!match) return null;
  const wall = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
  if (!Number.isFinite(wall)) return null;
  const offsetAt = (at: number): number => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(at)
        .map((part) => [part.type, part.value]),
    );
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute)) - Math.floor(at / MIN) * MIN;
  };
  const first = wall - offsetAt(wall);
  return wall - offsetAt(first);
};

const clock = (at: number, zone: string, withDay: boolean): string => {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "numeric",
      minute: "2-digit",
      ...(withDay ? { weekday: "short", month: "short", day: "numeric" } : {}),
    }).format(at);
  } catch {
    return new Date(at).toISOString().slice(0, 16).replace("T", " ");
  }
};

const errorText = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/gu, " ").slice(0, 300);

const log = (event: string, fields: Record<string, unknown> = {}): void => {
  console.log(JSON.stringify({ event: `email_${event}`, ...fields }));
};

const liveAccounts = async (ctx: OwnerContext): Promise<LiveAccount[]> => {
  const fake = fakeGmailInboxes(ctx);
  if (fake.length > 0) return fake.map((email) => ({ email, get: async () => fakeGmailFetcher(ctx.db, email, () => ctx.now) }));
  if (!stellaGoogleAvailable(ctx.env)) return [];
  const tokens = await stellaGmailTokens(ctx);
  return tokens.map((account) => ({
    email: account.email.toLowerCase(),
    get: async () => gmailFetcher(await account.accessToken()),
  }));
};

const composioGmailOnly = (db: OwnerDbReader): boolean =>
  Boolean(db.one("SELECT 1 AS present FROM integration_connections WHERE integration_id = 'gmail'"));

const planOf = (ctx: { db: OwnerDbReader }, snapshot?: OwnerSnapshot): "free" | "paid" =>
  (snapshot?.plan ?? stateOf(ctx.db)?.plan ?? "free") === "free" ? "free" : "paid";

const ownKeyRow = (db: OwnerDbReader): { status: string; updated_at: number } | null => {
  try {
    return db.one<{ status: string; updated_at: number }>(
      "SELECT status, updated_at FROM provider_credentials WHERE provider = 'openrouter'",
    );
  } catch {
    return null;
  }
};

const payerOf = (ctx: Reader): "stella" | "own_key" | "server" => {
  if (ownerModeEnabled(ctx.env)) return "server";
  const key = ownKeyRow(ctx.db);
  if (key?.status !== "ok") return "stella";
  const refusedAt = stateOf(ctx.db)?.own_key_refused_at ?? null;
  return refusedAt !== null && refusedAt >= key.updated_at && ctx.now - refusedAt < OWN_KEY_RETRY_MS ? "stella" : "own_key";
};

/** Decisions already under way hold their share of the caps until they settle or their lease lapses. */
const gateCapped = (ctx: Reader, plan: "free" | "paid", zone: string, at: number): boolean => {
  const state = stateOf(ctx.db);
  const { month, day } = localParts(ctx.now, zone);
  const sameMonth = state?.month === month;
  const own = payerOf(ctx) !== "stella";
  const held = ctx.db.one<{ count: number; tokens: number }>(
    "SELECT COUNT(*) AS count, COALESCE(SUM(est_tokens), 0) AS tokens FROM email_gate_claims WHERE lease_until > ?",
    at,
  ) ?? { count: 0, tokens: 0 };
  const costUsd = own
    ? 0
    : (((sameMonth ? state.month_tokens : 0) + held.tokens) / 1_000_000) * DECISION_INPUT_USD_PER_M +
      (sameMonth ? state.month_line_usd : 0);
  const caps = own ? { perDay: OWN_KEY_PER_DAY, usdPerMonth: Number.POSITIVE_INFINITY } : CAPS[plan];
  const today = (state?.sort_day === day ? state.sorted_today : 0) + held.count;
  return costUsd >= caps.usdPerMonth || today >= caps.perDay;
};

const ownKeyRefused = (ctx: OwnerContext, message: string): void => {
  ctx.db.run(
    "UPDATE email_state SET own_key_refused_at = ?, own_key_error = ?, updated_at = ? WHERE id = 1",
    ctx.now,
    message.slice(0, 300),
    ctx.now,
  );
  log("own_key_refused", { owner: ctx.ownerId.slice(0, 12), message: message.slice(0, 200) });
};

const recordGate = (ctx: OwnerContext, zone: string, inputTokens: number): void => {
  const { month, day } = localParts(ctx.now, zone);
  const own = payerOf(ctx) !== "stella";
  const tokens = own ? 0 : inputTokens;
  const ownUsd = own ? (inputTokens / 1_000_000) * DECISION_INPUT_USD_PER_M : 0;
  ctx.db.run(
    `UPDATE email_state SET
       month_sorted = CASE WHEN month = ? THEN month_sorted + 1 ELSE 1 END,
       month_tokens = CASE WHEN month = ? THEN month_tokens + ? ELSE ? END,
       month_line_usd = CASE WHEN month = ? THEN month_line_usd ELSE 0 END,
       month_own_usd = CASE WHEN month = ? THEN month_own_usd + ? ELSE ? END,
       month = ?,
       sorted_today = CASE WHEN sort_day = ? THEN sorted_today + 1 ELSE 1 END,
       sort_day = ?,
       updated_at = ?
     WHERE id = 1`,
    month,
    month,
    tokens,
    tokens,
    month,
    month,
    ownUsd,
    ownUsd,
    month,
    day,
    day,
    ctx.now,
  );
};

const accessOf = (ctx: OwnerContext, snapshot: OwnerSnapshot): SorterAccess => ({
  env: ctx.env,
  ownerId: ctx.ownerId,
  ownerGeneration: snapshot.ownerGeneration,
  execution: snapshot.execution,
  audience: snapshot.allowance.audience,
  budgetMicroCents: snapshot.allowance.budgetMicroCents,
  ...(payerOf(ctx) === "own_key"
    ? { ownKey: "openrouter" as const, onOwnKeyRefused: (message: string) => ownKeyRefused(ctx, message) }
    : {}),
});

const rulesOf = (db: OwnerDbReader): RuleRow[] =>
  db.all<RuleRow>(
    "SELECT rule_id, text, match_text, action, created_at, fired_count, last_fired_at FROM email_rules ORDER BY created_at",
  );

const kindOf = (action: string): EmailRuleKind => (action === "act" ? "act" : action === "ignore" ? "ignore" : "wake");

const toRule = (row: RuleRow): EmailRule => ({
  ruleId: row.rule_id,
  text: row.text,
  when: row.match_text,
  kind: kindOf(row.action),
  createdAt: row.created_at,
  firedCount: row.fired_count,
  ...(row.last_fired_at !== null ? { lastFiredAt: row.last_fired_at } : {}),
});

const ruleId = (): string => `r${crypto.randomUUID().replace(/-/gu, "").slice(0, 10)}`;

const rulesText = (db: OwnerDbReader): string => {
  const rules = rulesOf(db).map(toRule);
  const note = stateOf(db)?.note?.trim() ?? "";
  return [
    note ? `What matters to the user, in their words: ${note}` : "",
    rules.length > 0
      ? `The user's email rules:\n${rules.map((rule) => `- ${rule.ruleId} (${rule.kind}): "${rule.text}" — about: ${rule.when}`).join("\n")}`
      : "The user has no email rules yet.",
  ]
    .filter(Boolean)
    .join("\n");
};

const wroteTo = (db: OwnerDbReader, address: string): number =>
  db.one<{ sent_count: number }>("SELECT sent_count FROM email_people WHERE address = ?", address)?.sent_count ?? 0;

const notePeople = (ctx: OwnerContext, mail: GmailMail): void => {
  for (const address of [...addressesIn(mail.to), ...addressesIn(mail.cc)]) {
    ctx.db.run(
      `INSERT INTO email_people (address, sent_count, last_at) VALUES (?, 1, ?)
       ON CONFLICT (address) DO UPDATE SET sent_count = sent_count + 1, last_at = excluded.last_at`,
      address,
      mail.receivedAt,
    );
  }
};

type GateOutcome =
  | { state: "done"; urgentP: number; ruleId?: string }
  | { state: "off" | "skipped" | "capped" | "denied" | "retry" | "busy" };

const estimatedTokens = (input: WakeInput): number =>
  Math.ceil(
    (input.note.length + input.from.length + input.to.length + input.cc.length + input.subject.length + Math.min(input.text.length, 1_200)) / 4 +
      input.rules.reduce((sum, rule) => sum + rule.when.length / 4 + 8, 0),
  ) + 400;

/** Claims the decision for this message and its share of the caps before calling out; one decision per message at a time. */
const gateOne = async (
  ctx: OwnerContext,
  snapshot: OwnerSnapshot,
  zone: string,
  account: string,
  mail: GmailMail,
): Promise<GateOutcome> => {
  if (gateSwitchedOff(ctx)) return { state: "off" };
  const claimedAt = Date.now();
  ctx.db.run("DELETE FROM email_gate_claims WHERE lease_until <= ?", claimedAt);
  if (ctx.db.one("SELECT 1 AS held FROM email_gate_claims WHERE account = ? AND message_id = ?", account, mail.id)) {
    return { state: "busy" };
  }
  if (gateCapped(ctx, planOf(ctx, snapshot), zone, claimedAt)) return { state: "capped" };
  const wakeRules = rulesOf(ctx.db).filter((rule) => kindOf(rule.action) !== "ignore");
  const input: WakeInput = {
    note: stateOf(ctx.db)?.note ?? "",
    account,
    from: mail.from,
    to: mail.to,
    cc: mail.cc,
    subject: mail.subject,
    receivedAt: mail.receivedAt,
    text: mail.text,
    bulk: mail.bulk,
    wroteToSender: wroteTo(ctx.db, mail.fromAddress),
    rules: wakeRules.map((rule) => ({ ruleId: rule.rule_id, when: rule.match_text })),
  };
  ctx.db.run(
    "INSERT INTO email_gate_claims (account, message_id, est_tokens, lease_until) VALUES (?, ?, ?, ?)",
    account,
    mail.id,
    estimatedTokens(input),
    claimedAt + GATE_LEASE_MS,
  );
  try {
    const verdict = await checkWake(accessOf(ctx, snapshot), input);
    recordGate(ctx, zone, verdict.inputTokens);
    return { state: "done", urgentP: verdict.urgentP, ...(verdict.ruleId ? { ruleId: verdict.ruleId } : {}) };
  } catch (error) {
    if (error instanceof DecisionRefused) return { state: "denied" };
    log("gate_failed", { message: errorText(error) });
    return { state: "retry" };
  } finally {
    ctx.db.run("DELETE FROM email_gate_claims WHERE account = ? AND message_id = ?", account, mail.id);
  }
};

const wantsWake = (gate: GateOutcome): gate is { state: "done"; urgentP: number; ruleId?: string } =>
  gate.state === "done" && (gate.ruleId !== undefined || gate.urgentP >= WAKE_THRESHOLD);

type TurnOutcome = { kind: "started" } | { kind: "retry"; definite: boolean } | { kind: "refused" };

const startStellaTurn = async (
  ctx: OwnerContext,
  input: { clientMsgId: string; prompt: string; title: string },
): Promise<TurnOutcome> => {
  const conversationId = readMainConversationId(ctx.db);
  if (!conversationId) return { kind: "refused" };
  try {
    const snapshot = await ctx.host.snapshot();
    const target = await ctx.host
      .agentReportTarget({ conversationId, ownerGeneration: snapshot.ownerGeneration })
      .catch(() => null);
    const deviceId = target?.kind === "device" ? resolveCurrentDeviceId(ctx.db, target.deviceId) : undefined;
    const targetDeviceId = snapshot.devices?.find((device) => device.deviceId === deviceId)?.capabilities?.includes("email-page")
      ? deviceId
      : undefined;
    await ctx.host.startScheduledTurn({
      ownerGeneration: snapshot.ownerGeneration,
      conversationId,
      clientMsgId: input.clientMsgId,
      prompt: input.prompt,
      title: input.title,
      ...(targetDeviceId ? { targetDeviceId } : {}),
    });
    return { kind: "started" };
  } catch (error) {
    log("turn_failed", { owner: ctx.ownerId.slice(0, 12), message: errorText(error) });
    if (error instanceof ScheduledTurnError) return error.retryable ? { kind: "retry", definite: true } : { kind: "refused" };
    return { kind: "retry", definite: false };
  }
};

const unreadRows = (db: OwnerDbReader): MailRow[] =>
  db.all<MailRow>("SELECT * FROM email_mail WHERE read_at IS NULL ORDER BY received_at ASC");

const unreadIncoming = (db: OwnerDbReader): number =>
  db.one<{ count: number }>("SELECT COUNT(*) AS count FROM email_mail WHERE read_at IS NULL AND direction = 'in'")?.count ?? 0;

const accountsLine = (db: OwnerDbReader): string =>
  db.all<{ email: string }>("SELECT email FROM email_accounts ORDER BY created_at").map((row) => row.email).join(", ");

const nextReadAt = (now: number, zone: string, plan: "free" | "paid"): number => {
  const hours = READ_HOURS[plan];
  for (let offset = 0; offset <= 2; offset += 1) {
    const day = localParts(now + offset * DAY, zone).day;
    for (const hour of hours) {
      const at = zonedTime(`${day} ${String(hour).padStart(2, "0")}:00`, zone);
      if (at !== null && at > now + MIN) return at;
    }
  }
  return now + DAY;
};

const scheduleRead = (ctx: OwnerContext, plan: "free" | "paid", zone: string): void => {
  const at = nextReadAt(ctx.now, zone, plan);
  ctx.db.run("UPDATE email_state SET next_read_at = ?, updated_at = ? WHERE id = 1", at, ctx.now);
  ctx.jobs.schedule(READ_JOB, at, {}, { id: READ_JOB });
};

const runRead = async (ctx: OwnerContext): Promise<void> => {
  const fence = admit(ctx.db);
  if (!fence) return;
  const snapshot = await ctx.host.snapshot();
  hold(ctx, fence);
  const zone = zoneOf(ctx, snapshot);
  const plan = planOf(ctx, snapshot);
  try {
    await runSync(ctx, {}).catch((error: unknown) => {
      if (error instanceof StaleEmailRun) throw error;
      log("sync_failed", { owner: ctx.ownerId.slice(0, 12), message: errorText(error) });
    });
    hold(ctx, fence);
    const count = unreadIncoming(ctx.db);
    if (count > 0) {
      await startStellaTurn(ctx, {
        clientMsgId: `email-read:${ctx.now}`,
        title: "Email",
        prompt: `Scheduled email read (${clock(ctx.now, zone, false)}): ${count} new email${count === 1 ? "" : "s"} since your last read, in ${accountsLine(ctx.db)}. Read them with the email tool's inbox and bring the Email page up to date.`,
      });
      log("read_started", { owner: ctx.ownerId.slice(0, 12), count });
    }
  } finally {
    if (holds(ctx.db, fence)) scheduleRead(ctx, plan, zone);
  }
};

type WakeRow = {
  wake_id: string;
  client_msg_id: string;
  rule_ids: string;
  wake_day: string;
  attempts: number;
  next_at: number;
  created_at: number;
};

const idList = (json: string): string[] => {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
};

const placeholders = (count: number): string => Array.from({ length: count }, () => "?").join(", ");

/** Quiet hours and the daily cap hold the mail for the next read; otherwise one wake slot is reserved for the batch. */
const openWake = (ctx: OwnerContext, plan: "free" | "paid", zone: string): WakeRow | null => {
  const rows = ctx.db.all<MailRow>(
    "SELECT * FROM email_mail WHERE woke = 1 AND read_at IS NULL AND wake_id IS NULL ORDER BY received_at ASC",
  );
  if (rows.length === 0) return null;
  const ids = rows.map((row) => row.mail_id);
  const rules = new Map(rulesOf(ctx.db).map((rule) => [rule.rule_id, rule] as const));
  const ruleIds = [...new Set(rows.flatMap((row) => (row.rule_id && rules.has(row.rule_id) ? [row.rule_id] : [])))];
  const { day, hour } = localParts(ctx.now, zone);
  const state = stateOf(ctx.db);
  const today = state?.wake_day === day ? (state.wakes_today ?? 0) : 0;
  const quiet = ruleIds.length === 0 && (hour >= QUIET_FROM_HOUR || hour < QUIET_UNTIL_HOUR);
  if (quiet || today >= WAKES_PER_DAY[plan]) {
    ctx.db.run(`UPDATE email_mail SET woke = 3 WHERE woke = 1 AND mail_id IN (${placeholders(ids.length)})`, ...ids);
    log("wake_held", { owner: ctx.ownerId.slice(0, 12), count: rows.length });
    return null;
  }
  ctx.db.run("UPDATE email_state SET wakes_today = ?, wake_day = ?, updated_at = ? WHERE id = 1", today + 1, day, ctx.now);
  const wakeId = `w${crypto.randomUUID().replace(/-/gu, "").slice(0, 20)}`;
  const batch: WakeRow = {
    wake_id: wakeId,
    client_msg_id: `email-wake:${wakeId}`,
    rule_ids: JSON.stringify(ruleIds),
    wake_day: day,
    attempts: 0,
    next_at: ctx.now,
    created_at: ctx.now,
  };
  ctx.db.run(
    "INSERT INTO email_wakes (wake_id, client_msg_id, rule_ids, wake_day, attempts, next_at, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)",
    batch.wake_id,
    batch.client_msg_id,
    batch.rule_ids,
    batch.wake_day,
    batch.next_at,
    batch.created_at,
  );
  ctx.db.run(`UPDATE email_mail SET wake_id = ? WHERE mail_id IN (${placeholders(ids.length)})`, wakeId, ...ids);
  return batch;
};

const closeWake = (ctx: OwnerContext, batch: WakeRow, refund: boolean): void => {
  ctx.db.run("UPDATE email_mail SET woke = 3, wake_id = NULL WHERE wake_id = ? AND woke = 1", batch.wake_id);
  ctx.db.run("UPDATE email_mail SET wake_id = NULL WHERE wake_id = ?", batch.wake_id);
  if (refund) {
    ctx.db.run(
      "UPDATE email_state SET wakes_today = MAX(0, wakes_today - 1), updated_at = ? WHERE id = 1 AND wake_day = ?",
      ctx.now,
      batch.wake_day,
    );
  }
  ctx.db.run("DELETE FROM email_wakes WHERE wake_id = ?", batch.wake_id);
};

const scheduleWakeIfWaiting = (ctx: OwnerContext, at: number): void => {
  if (ctx.db.one("SELECT 1 AS waiting FROM email_mail WHERE woke = 1 AND read_at IS NULL AND wake_id IS NULL LIMIT 1")) {
    ctx.jobs.schedule(WAKE_JOB, at, {}, { id: WAKE_JOB });
  }
};

const runWake = async (ctx: OwnerContext): Promise<void> => {
  const fence = admit(ctx.db);
  if (!fence) return;
  const snapshot = await ctx.host.snapshot();
  hold(ctx, fence);
  const zone = zoneOf(ctx, snapshot);
  let batch = ctx.db.one<WakeRow>("SELECT * FROM email_wakes ORDER BY created_at ASC LIMIT 1");
  if (batch && batch.next_at > Date.now()) {
    ctx.jobs.schedule(WAKE_JOB, batch.next_at, {}, { id: WAKE_JOB });
    return;
  }
  batch ??= openWake(ctx, planOf(ctx, snapshot), zone);
  if (!batch) return;
  const rows = ctx.db.all<MailRow>("SELECT * FROM email_mail WHERE wake_id = ? AND read_at IS NULL ORDER BY received_at ASC", batch.wake_id);
  if (rows.length === 0) {
    closeWake(ctx, batch, true);
    scheduleWakeIfWaiting(ctx, ctx.now + WAKE_DEBOUNCE_MS);
    return;
  }
  const rules = new Map(rulesOf(ctx.db).map((rule) => [rule.rule_id, rule] as const));
  const matched = idList(batch.rule_ids).flatMap((id) => (rules.get(id) ? [rules.get(id)!] : []));
  const about = rows
    .slice(0, 5)
    .map((row) => `${row.from_name || row.from_address}, "${row.subject}" (${row.account})`)
    .join("; ");
  const ruleLines = [...new Set(matched.map((rule) => rule.action === "act" ? `Their instruction: "${rule.text}"` : `They asked to hear about it at once ("${rule.text}"): if it matches, mark its page item urgent so it reaches their phone.`))];
  const outcome = await startStellaTurn(ctx, {
    clientMsgId: batch.client_msg_id,
    title: "Email",
    prompt: [
      `Email that may not wait: ${rows.length === 1 ? "an email" : `${rows.length} emails`} just arrived that ${matched.length > 0 ? "match the user's email rules" : "the gate thinks shouldn't wait for your next read"}: ${about}.`,
      ...ruleLines,
      "Read the new mail with the email tool's inbox and decide.",
    ].join("\n"),
  });
  hold(ctx, fence);
  const current = ctx.db.one<WakeRow>("SELECT * FROM email_wakes WHERE wake_id = ?", batch.wake_id);
  if (!current) return;
  if (outcome.kind === "started") {
    ctx.db.run("UPDATE email_mail SET woke = 2, wake_id = NULL WHERE wake_id = ?", batch.wake_id);
    for (const rule of matched) {
      ctx.db.run("UPDATE email_rules SET fired_count = fired_count + 1, last_fired_at = ? WHERE rule_id = ?", ctx.now, rule.rule_id);
    }
    ctx.db.run("DELETE FROM email_wakes WHERE wake_id = ?", batch.wake_id);
    scheduleWakeIfWaiting(ctx, ctx.now + WAKE_DEBOUNCE_MS);
    log("woke", { owner: ctx.ownerId.slice(0, 12), count: rows.length, attempts: current.attempts + 1 });
    return;
  }
  const delay = outcome.kind === "retry" ? WAKE_RETRY_MS[current.attempts] : undefined;
  if (delay === undefined) {
    closeWake(ctx, current, true);
    scheduleWakeIfWaiting(ctx, ctx.now + WAKE_DEBOUNCE_MS);
    log("wake_given_up", { owner: ctx.ownerId.slice(0, 12), count: rows.length, attempts: current.attempts + 1 });
    return;
  }
  const attempts = current.attempts + 1;
  const nextAt = Date.now() + delay;
  ctx.db.run(
    "UPDATE email_wakes SET attempts = ?, next_at = ?, client_msg_id = ? WHERE wake_id = ?",
    attempts,
    nextAt,
    outcome.kind === "retry" && outcome.definite ? `email-wake:${current.wake_id}:${attempts}` : current.client_msg_id,
    current.wake_id,
  );
  ctx.jobs.schedule(WAKE_JOB, nextAt, {}, { id: WAKE_JOB });
  log("wake_retry", { owner: ctx.ownerId.slice(0, 12), attempts });
};

const isIncoming = (labels: string[]): boolean =>
  labels.includes("INBOX") && !labels.some((label) => label === "SENT" || label === "DRAFT" || label === "SPAM" || label === "TRASH");

const snippetOf = (text: string): string =>
  text
    .split("\n")
    .filter((line) => !/^\s*>/u.test(line))
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, SNIPPET_CHARS);

const insertMail = (ctx: OwnerContext, account: string, mail: GmailMail, direction: "in" | "out", gate: GateOutcome | null): void => {
  const verdict = gate?.state === "done" ? gate : null;
  const retry = direction === "in" && gate?.state === "retry";
  ctx.db.run(
    `INSERT INTO email_mail (mail_id, account, message_id, thread_id, direction, from_name, from_address, to_line, cc_line, subject,
       snippet, bulk, attachments, received_at, arrived_at, urgent_p, rule_id, woke, gate, gate_attempts, gate_next_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account, message_id) DO NOTHING`,
    `m-${crypto.randomUUID()}`,
    account,
    mail.id,
    mail.threadId,
    direction,
    mail.fromName.slice(0, 200),
    mail.fromAddress.slice(0, 320),
    mail.to.slice(0, 600),
    mail.cc.slice(0, 600),
    mail.subject.slice(0, 300),
    snippetOf(mail.text),
    mail.bulk ? 1 : 0,
    mail.attachments.length > 0 ? JSON.stringify(mail.attachments.map((entry) => entry.filename).filter(Boolean).slice(0, 8)) : null,
    mail.receivedAt,
    ctx.now,
    verdict?.urgentP ?? null,
    verdict?.ruleId ?? null,
    direction === "in" && gate && wantsWake(gate) ? 1 : 0,
    direction === "in" ? (gate?.state ?? null) : null,
    retry ? 1 : 0,
    retry ? Date.now() + GATE_RETRY_MS[0] : null,
  );
};

const scheduleGateRetry = (ctx: OwnerContext): void => {
  const next = ctx.db.one<{ at: number | null }>("SELECT MIN(gate_next_at) AS at FROM email_mail WHERE gate = 'retry'")?.at;
  if (next) ctx.jobs.schedule(GATE_JOB, next, {}, { id: GATE_JOB });
};

type QueueSource = "history" | "resync" | "backfill";

const mailKnown = (db: OwnerDbReader, account: string, messageId: string): boolean =>
  Boolean(db.one("SELECT 1 AS present FROM email_mail WHERE account = ? AND message_id = ?", account, messageId));

/** `later`: another run holds this message's decision; the queue keeps it. */
const processMessage = async (
  ctx: OwnerContext,
  fence: Fence,
  snapshot: OwnerSnapshot,
  zone: string,
  account: string,
  get: Fetcher,
  messageId: string,
  source: QueueSource,
): Promise<"done" | "later"> => {
  if (mailKnown(ctx.db, account, messageId)) return "done";
  const mail = await gmailReadMail(get, messageId);
  hold(ctx, fence);
  if (!mail || mail.receivedAt < ctx.now - 2 * DAY || mailKnown(ctx.db, account, messageId)) return "done";
  if (mail.labelIds.includes("SENT")) {
    notePeople(ctx, mail);
    insertMail(ctx, account, mail, "out", null);
    return "done";
  }
  if (!isIncoming(mail.labelIds) || mail.fromAddress === account) return "done";
  const gated = source === "history" || (source === "resync" && Date.now() - mail.receivedAt < GATE_FRESH_MS);
  const gate: GateOutcome = gated ? await gateOne(ctx, snapshot, zone, account, mail) : { state: "skipped" };
  hold(ctx, fence);
  if (gate.state === "busy") return "later";
  insertMail(ctx, account, mail, "in", gate);
  if (wantsWake(gate)) ctx.jobs.schedule(WAKE_JOB, ctx.now + WAKE_DEBOUNCE_MS, {}, { id: WAKE_JOB });
  if (gate.state === "retry") scheduleGateRetry(ctx);
  return "done";
};

const accountRow = (db: OwnerDbReader, email: string): AccountRow | null =>
  db.one<AccountRow>("SELECT * FROM email_accounts WHERE email = ?", email);

const markSynced = (ctx: OwnerContext, email: string, error: string | null): void => {
  ctx.db.run("UPDATE email_accounts SET last_sync_at = ?, last_error = ? WHERE email = ?", ctx.now, error, email);
};

const enqueue = (ctx: OwnerContext, account: string, ids: readonly string[], source: QueueSource): void => {
  const at = Date.now();
  ids.forEach((id, index) => {
    if (mailKnown(ctx.db, account, id)) return;
    ctx.db.run(
      `INSERT INTO email_sync_queue (account, message_id, source, discovered_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (account, message_id) DO NOTHING`,
      account,
      id,
      source,
      at + index,
    );
  });
};

const queued = (db: OwnerDbReader, account: string): boolean =>
  Boolean(db.one("SELECT 1 AS present FROM email_sync_queue WHERE account = ? LIMIT 1", account));

/** Every queued message leaves the queue once it is stored or deliberately skipped, so each continuation moves forward. */
const drainQueue = async (
  ctx: OwnerContext,
  fence: Fence,
  snapshot: OwnerSnapshot,
  zone: string,
  account: string,
  get: Fetcher,
): Promise<boolean> => {
  for (let index = 0; index < MAX_PER_SYNC; index += 1) {
    const now = Date.now();
    const next = ctx.db.one<{ message_id: string; source: QueueSource; attempts: number }>(
      `SELECT message_id, source, attempts FROM email_sync_queue
        WHERE account = ? AND (lease_until IS NULL OR lease_until <= ?)
        ORDER BY discovered_at ASC, message_id ASC LIMIT 1`,
      account,
      now,
    );
    if (!next) break;
    ctx.db.run(
      "UPDATE email_sync_queue SET lease_until = ? WHERE account = ? AND message_id = ?",
      now + QUEUE_LEASE_MS,
      account,
      next.message_id,
    );
    let outcome: "done" | "later";
    try {
      outcome = await processMessage(ctx, fence, snapshot, zone, account, get, next.message_id, next.source);
    } catch (error) {
      if (error instanceof StaleEmailRun) throw error;
      hold(ctx, fence);
      if (next.attempts + 1 >= QUEUE_MAX_ATTEMPTS) {
        ctx.db.run("DELETE FROM email_sync_queue WHERE account = ? AND message_id = ?", account, next.message_id);
        log("queue_dropped", { owner: ctx.ownerId.slice(0, 12), message: errorText(error) });
      } else {
        ctx.db.run(
          "UPDATE email_sync_queue SET attempts = attempts + 1, lease_until = NULL WHERE account = ? AND message_id = ?",
          account,
          next.message_id,
        );
      }
      throw error;
    }
    if (outcome === "later") {
      ctx.db.run("UPDATE email_sync_queue SET lease_until = NULL WHERE account = ? AND message_id = ?", account, next.message_id);
      return true;
    }
    ctx.db.run("DELETE FROM email_sync_queue WHERE account = ? AND message_id = ?", account, next.message_id);
  }
  return queued(ctx.db, account);
};

const setCursor = (ctx: OwnerContext, email: string, historyId: string, pageToken: string | null): void => {
  ctx.db.run("UPDATE email_accounts SET history_id = ?, history_page_token = ? WHERE email = ?", historyId, pageToken, email);
};

/**
 * Reads history a page at a time: each page's messages are queued before the cursor moves past its last record,
 * and the mailbox head is adopted only from the last page.
 */
const historyStep = async (ctx: OwnerContext, fence: Fence, email: string, get: Fetcher): Promise<boolean> => {
  for (let page = 0; page < HISTORY_PAGES_PER_RUN; page += 1) {
    const row = accountRow(ctx.db, email);
    if (!row?.history_id || row.resync_state) return Boolean(row?.resync_state);
    let answer: Awaited<ReturnType<typeof gmailHistoryPage>>;
    try {
      answer = await gmailHistoryPage(get, row.history_id, row.history_page_token ?? undefined);
    } catch (error) {
      if (!(error instanceof GmailPageTokenRejected)) throw error;
      hold(ctx, fence);
      ctx.db.run(
        "UPDATE email_accounts SET history_page_token = NULL WHERE email = ? AND history_id = ? AND history_page_token = ?",
        email,
        row.history_id,
        row.history_page_token,
      );
      continue;
    }
    hold(ctx, fence);
    if (answer.expired) {
      ctx.db.run(
        `UPDATE email_accounts SET resync_state = 'needed', resync_baseline = NULL, resync_page_token = NULL,
           history_page_token = NULL WHERE email = ? AND history_id = ?`,
        email,
        row.history_id,
      );
      log("history_expired", { owner: ctx.ownerId.slice(0, 12) });
      return true;
    }
    enqueue(ctx, email, answer.candidates, "history");
    const now = accountRow(ctx.db, email);
    if (!now || now.history_id !== row.history_id || now.history_page_token !== row.history_page_token) continue;
    if (answer.nextPageToken) {
      if (answer.lastRecordId && historyIdAfter(answer.lastRecordId, row.history_id)) setCursor(ctx, email, answer.lastRecordId, null);
      else setCursor(ctx, email, row.history_id, answer.nextPageToken);
      continue;
    }
    let head = row.history_id;
    for (const candidate of [answer.lastRecordId, answer.historyId]) {
      if (candidate && historyIdAfter(candidate, head)) head = candidate;
    }
    setCursor(ctx, email, head, null);
    return false;
  }
  return true;
};

/**
 * Gmail no longer has history from the cursor: take a new baseline first, list everything in scope since the
 * window, then read history from the baseline so nothing that arrived meanwhile is missed.
 */
const resyncStep = async (ctx: OwnerContext, fence: Fence, email: string, get: Fetcher): Promise<boolean> => {
  if (!accountRow(ctx.db, email)?.resync_baseline) {
    const profile = await gmailProfile(get);
    hold(ctx, fence);
    if (!profile.historyId) throw new Error("Gmail sent no history id.");
    ctx.db.run(
      `UPDATE email_accounts SET resync_state = 'listing', resync_baseline = ?, resync_page_token = NULL
        WHERE email = ? AND resync_state IS NOT NULL AND resync_baseline IS NULL`,
      profile.historyId,
      email,
    );
  }
  for (let page = 0; page < RESYNC_PAGES_PER_RUN; page += 1) {
    const row = accountRow(ctx.db, email);
    if (!row?.resync_state || !row.resync_baseline) return false;
    let list: Awaited<ReturnType<typeof gmailListMessageIds>>;
    try {
      list = await gmailListMessageIds(get, RESYNC_QUERY, row.resync_page_token ?? undefined);
    } catch (error) {
      if (!(error instanceof GmailPageTokenRejected)) throw error;
      hold(ctx, fence);
      ctx.db.run("UPDATE email_accounts SET resync_page_token = NULL WHERE email = ?", email);
      continue;
    }
    hold(ctx, fence);
    const now = accountRow(ctx.db, email);
    if (!now?.resync_state || now.resync_baseline !== row.resync_baseline || now.resync_page_token !== row.resync_page_token) continue;
    enqueue(ctx, email, list.ids, "resync");
    if (list.nextPageToken) {
      ctx.db.run("UPDATE email_accounts SET resync_page_token = ? WHERE email = ?", list.nextPageToken, email);
      continue;
    }
    ctx.db.run(
      `UPDATE email_accounts SET history_id = resync_baseline, history_page_token = NULL,
         resync_state = NULL, resync_baseline = NULL, resync_page_token = NULL WHERE email = ?`,
      email,
    );
    log("history_resynced", { owner: ctx.ownerId.slice(0, 12) });
    return true;
  }
  return true;
};

const syncAccount = async (
  ctx: OwnerContext,
  fence: Fence,
  snapshot: OwnerSnapshot,
  zone: string,
  account: LiveAccount,
): Promise<boolean> => {
  if (!accountRow(ctx.db, account.email)) return false;
  const get = await account.get();
  hold(ctx, fence);
  const row = accountRow(ctx.db, account.email);
  if (!row) return false;
  let more = false;
  if (row.resync_state) more = await resyncStep(ctx, fence, account.email, get);
  else if (!row.history_id) {
    const profile = await gmailProfile(get);
    hold(ctx, fence);
    ctx.db.run("UPDATE email_accounts SET history_id = COALESCE(history_id, ?) WHERE email = ?", profile.historyId, account.email);
  } else more = await historyStep(ctx, fence, account.email, get);
  const waiting = await drainQueue(ctx, fence, snapshot, zone, account.email, get);
  hold(ctx, fence);
  markSynced(ctx, account.email, null);
  return more || waiting;
};

const runSync = async (ctx: OwnerContext, payload: unknown): Promise<void> => {
  const fence = admit(ctx.db);
  if (!fence) return;
  const target = payload && typeof payload === "object" ? String((payload as Record<string, unknown>).account ?? "") : "";
  const snapshot = await ctx.host.snapshot();
  hold(ctx, fence);
  ctx.db.run("UPDATE email_state SET plan = ? WHERE id = 1", snapshot.plan);
  const zone = zoneOf(ctx, snapshot);
  const accounts = (await liveAccounts(ctx)).filter((account) => !target || account.email === target);
  hold(ctx, fence);
  for (const account of accounts) {
    try {
      const more = await syncAccount(ctx, fence, snapshot, zone, account);
      if (more) ctx.jobs.schedule(SYNC_JOB, Date.now() + 2_000, { account: account.email }, { id: `${SYNC_JOB}:${account.email}` });
    } catch (error) {
      if (error instanceof StaleEmailRun) throw error;
      hold(ctx, fence);
      log("sync_failed", { owner: ctx.ownerId.slice(0, 12), message: errorText(error) });
      markSynced(ctx, account.email, errorText(error));
      const row = accountRow(ctx.db, account.email);
      if (row && (row.resync_state || row.history_page_token || queued(ctx.db, account.email))) {
        ctx.jobs.schedule(SYNC_JOB, Date.now() + SYNC_RETRY_MS, { account: account.email }, { id: `${SYNC_JOB}:${account.email}` });
      }
    }
  }
};

const gateRetryRows = (db: OwnerDbReader, now: number): MailRow[] =>
  db.all<MailRow>(
    "SELECT * FROM email_mail WHERE gate = 'retry' AND gate_next_at <= ? ORDER BY gate_next_at ASC LIMIT 10",
    now,
  );

/** Retries decisions that failed for a passing reason, while the message is still fresh enough to matter. */
const runGateRetry = async (ctx: OwnerContext): Promise<void> => {
  const fence = admit(ctx.db);
  if (!fence) return;
  ctx.db.run(
    "UPDATE email_mail SET gate = 'failed', gate_next_at = NULL WHERE gate = 'retry' AND received_at < ?",
    Date.now() - GATE_FRESH_MS,
  );
  const due = gateRetryRows(ctx.db, Date.now());
  if (due.length === 0) {
    scheduleGateRetry(ctx);
    return;
  }
  const snapshot = await ctx.host.snapshot();
  hold(ctx, fence);
  const zone = zoneOf(ctx, snapshot);
  const accounts = await liveAccounts(ctx);
  hold(ctx, fence);
  for (const row of due) {
    const account = accounts.find((entry) => entry.email === row.account);
    let gate: GateOutcome = { state: "retry" };
    try {
      const mail = account ? await gmailReadMail(await account.get(), row.message_id) : null;
      hold(ctx, fence);
      gate = mail ? await gateOne(ctx, snapshot, zone, row.account, mail) : { state: "skipped" };
    } catch (error) {
      if (error instanceof StaleEmailRun) throw error;
      log("gate_retry_failed", { message: errorText(error) });
    }
    hold(ctx, fence);
    if (gate.state === "busy") continue;
    if (gate.state === "retry") {
      const delay = GATE_RETRY_MS[row.gate_attempts];
      ctx.db.run(
        "UPDATE email_mail SET gate = ?, gate_attempts = gate_attempts + 1, gate_next_at = ? WHERE mail_id = ? AND gate = 'retry'",
        delay === undefined ? "failed" : "retry",
        delay === undefined ? null : Date.now() + delay,
        row.mail_id,
      );
      continue;
    }
    const verdict = gate.state === "done" ? gate : null;
    ctx.db.run(
      `UPDATE email_mail SET gate = ?, gate_next_at = NULL, urgent_p = ?, rule_id = ?,
         woke = CASE WHEN read_at IS NULL AND ? = 1 THEN 1 ELSE woke END
       WHERE mail_id = ? AND gate = 'retry'`,
      gate.state,
      verdict?.urgentP ?? null,
      verdict?.ruleId ?? null,
      wantsWake(gate) ? 1 : 0,
      row.mail_id,
    );
    if (wantsWake(gate)) ctx.jobs.schedule(WAKE_JOB, ctx.now + WAKE_DEBOUNCE_MS, {}, { id: WAKE_JOB });
  }
  scheduleGateRetry(ctx);
};

const indexWatch = async (ctx: OwnerContext, address: string, on: boolean): Promise<void> => {
  const db = ctx.env.DB;
  if (!db) return;
  if (on) {
    await db
      .prepare("INSERT INTO gmail_watch (address, owner_id, updated_at) VALUES (?, ?, ?) ON CONFLICT (address, owner_id) DO UPDATE SET updated_at = excluded.updated_at")
      .bind(address, ctx.ownerId, ctx.now)
      .run();
  } else {
    await db.prepare("DELETE FROM gmail_watch WHERE address = ? AND owner_id = ?").bind(address, ctx.ownerId).run();
  }
};

/** Gmail's stop ends push for the whole inbox, so another owner watching the same address keeps it. */
const watchedElsewhere = async (ctx: OwnerContext, address: string): Promise<boolean> => {
  const row = await ctx.env.DB?.prepare("SELECT 1 AS present FROM gmail_watch WHERE address = ? AND owner_id != ? LIMIT 1")
    .bind(address, ctx.ownerId)
    .first<{ present: number }>()
    .catch(() => null);
  return Boolean(row);
};

const watchAccount = async (ctx: OwnerContext, fence: Fence, account: LiveAccount): Promise<void> => {
  const topic = pushTopic(ctx);
  if (!topic) return;
  const get = await account.get();
  const watch = await gmailWatch(get, topic);
  hold(ctx, fence);
  ctx.db.run(
    "UPDATE email_accounts SET watch_expires_at = ?, history_id = COALESCE(history_id, ?) WHERE email = ?",
    watch.expiration || ctx.now + 7 * DAY,
    watch.historyId,
    account.email,
  );
  await indexWatch(ctx, account.email, true);
};

const forgetAccount = (ctx: OwnerContext, email: string): void => {
  ctx.db.run("DELETE FROM email_accounts WHERE email = ?", email);
  ctx.db.run("DELETE FROM email_sync_queue WHERE account = ?", email);
};

const reconcileAccounts = async (ctx: OwnerContext, fence: Fence, options: { backfill: boolean }): Promise<LiveAccount[]> => {
  const live = await liveAccounts(ctx);
  hold(ctx, fence);
  const known = ctx.db.all<AccountRow>("SELECT * FROM email_accounts");
  for (const row of known) {
    if (live.some((account) => account.email === row.email)) continue;
    forgetAccount(ctx, row.email);
    await indexWatch(ctx, row.email, false).catch(() => undefined);
  }
  hold(ctx, fence);
  for (const account of live) {
    const row = known.find((entry) => entry.email === account.email);
    if (!row) {
      ctx.db.run("INSERT INTO email_accounts (email, created_at) VALUES (?, ?) ON CONFLICT (email) DO NOTHING", account.email, ctx.now);
      try {
        const get = await account.get();
        const profile = await gmailProfile(get);
        hold(ctx, fence);
        ctx.db.run("UPDATE email_accounts SET history_id = COALESCE(history_id, ?) WHERE email = ?", profile.historyId, account.email);
        markSynced(ctx, account.email, null);
        if (options.backfill) {
          const recent = await gmailListMessageIds(get, BACKFILL_QUERY);
          hold(ctx, fence);
          enqueue(ctx, account.email, recent.ids.slice(0, BACKFILL_MAX), "backfill");
        }
        const people = await gmailSentPeople(get);
        hold(ctx, fence);
        for (const [address, entry] of people) {
          ctx.db.run(
            `INSERT INTO email_people (address, sent_count, last_at) VALUES (?, ?, ?)
             ON CONFLICT (address) DO UPDATE SET sent_count = MAX(sent_count, excluded.sent_count), last_at = MAX(last_at, excluded.last_at)`,
            address,
            entry.count,
            entry.lastAt,
          );
        }
        ctx.db.run("UPDATE email_accounts SET people_at = ? WHERE email = ?", ctx.now, account.email);
      } catch (error) {
        if (error instanceof StaleEmailRun) throw error;
        hold(ctx, fence);
        log("join_failed", { owner: ctx.ownerId.slice(0, 12), message: errorText(error) });
        markSynced(ctx, account.email, errorText(error));
      }
    }
    const current = accountRow(ctx.db, account.email);
    if (pushTopic(ctx) && !account.email.endsWith(`@${FAKE_GMAIL_DOMAIN}`) && (!current?.watch_expires_at || current.watch_expires_at - ctx.now < 7 * DAY - WATCH_RENEW_MS)) {
      await watchAccount(ctx, fence, account).catch((error: unknown) => {
        if (error instanceof StaleEmailRun) throw error;
        hold(ctx, fence);
        log("watch_failed", { owner: ctx.ownerId.slice(0, 12), message: errorText(error) });
        markSynced(ctx, account.email, `Live updates are off: ${errorText(error)}`);
      });
    }
  }
  return live;
};

const scheduleTick = (ctx: OwnerContext, delay?: number): void => {
  const live = ctx.db.one("SELECT 1 AS live FROM email_accounts WHERE watch_expires_at > ?", ctx.now);
  ctx.jobs.schedule(TICK_JOB, ctx.now + (delay ?? (live ? TICK_LIVE_MS : TICK_POLL_MS)), {}, { id: TICK_JOB });
};

const pageNeverWritten = (db: OwnerDbReader): boolean => !db.one("SELECT 1 AS present FROM email_page WHERE id = 1");

const runTick = async (ctx: OwnerContext): Promise<void> => {
  const fence = admit(ctx.db);
  if (!fence) return;
  try {
    for (const job of RETIRED_JOBS) ctx.jobs.cancel(job);
    const first = pageNeverWritten(ctx.db) && !ctx.db.one("SELECT 1 AS present FROM email_mail LIMIT 1");
    if (first) {
      ctx.db.run("DELETE FROM email_accounts");
      ctx.db.run("DELETE FROM email_sync_queue");
    }
    await reconcileAccounts(ctx, fence, { backfill: first });
    ctx.db.run("DELETE FROM email_mail WHERE received_at < ?", ctx.now - MAIL_RETENTION_MS);
    ctx.db.run("DELETE FROM email_draft_cleanup WHERE state != 'pending' AND updated_at < ?", ctx.now - DRAFT_TOMBSTONE_MS);
    ctx.db.run("DELETE FROM email_push_outbox WHERE state != 'pending' AND updated_at < ?", ctx.now - DAY);
    await runSync(ctx, {});
    hold(ctx, fence);
    const state = stateOf(ctx.db);
    if (first) {
      writePage(ctx, readPage(ctx.db, ctx.now));
      ctx.jobs.schedule(READ_JOB, ctx.now + 2_000, {}, { id: READ_JOB });
    } else if (!state?.next_read_at || state.next_read_at < ctx.now - HOUR) {
      const snapshot = await ctx.host.snapshot();
      hold(ctx, fence);
      scheduleRead(ctx, planOf(ctx, snapshot), zoneOf(ctx, snapshot));
    }
  } finally {
    if (holds(ctx.db, fence)) scheduleTick(ctx);
  }
};

const readPage = (db: OwnerDbReader, now: number): EmailPage => {
  const page = readEmailPage(db.one<{ json: string }>("SELECT json FROM email_page WHERE id = 1")?.json, now);
  const readAt = Math.max(
    page.readAt ?? 0,
    db.one<{ page_read_at: number | null }>("SELECT page_read_at FROM email_state WHERE id = 1")?.page_read_at ?? 0,
  );
  return readAt > 0 ? { ...page, readAt } : page;
};

const writePage = (ctx: OwnerContext, page: EmailPage): void => {
  ctx.db.run(
    `INSERT INTO email_page (id, json, updated_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
    JSON.stringify(page),
    ctx.now,
  );
};

/** Only ever moves forward, stamped when the read commits, apart from the page's items. */
const markPageRead = (ctx: OwnerContext, at: number): void => {
  ctx.db.run(
    "UPDATE email_state SET page_read_at = MAX(COALESCE(page_read_at, 0), ?), updated_at = ? WHERE id = 1",
    at,
    ctx.now,
  );
};

type PushRow = {
  push_id: string;
  item_id: string;
  title: string;
  body: string;
  accepted: string;
  state: string;
  attempts: number;
  next_at: number;
};

type PushState = "pending" | "accepted" | "no_phone" | "failed" | "canceled" | "disabled";

/** Recorded with the page change that made the item urgent, so the push outlives a failed send. */
const queueUrgentPush = (ctx: OwnerContext, item: EmailPageItem): string => {
  const pushId = `${item.id}:${ctx.now}`;
  ctx.db.run(
    `INSERT INTO email_push_outbox (push_id, item_id, title, body, state, next_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?) ON CONFLICT (push_id) DO NOTHING`,
    pushId,
    item.id,
    item.title,
    item.gist.slice(0, 300),
    ctx.now,
    ctx.now,
    ctx.now,
  );
  return pushId;
};

const settlePush = (ctx: OwnerContext, pushId: string, state: PushState, accepted: readonly string[], attempts: number, nextAt: number): void => {
  ctx.db.run(
    "UPDATE email_push_outbox SET state = ?, accepted = ?, attempts = ?, next_at = ?, updated_at = ? WHERE push_id = ?",
    state,
    JSON.stringify(accepted),
    attempts,
    nextAt,
    Date.now(),
    pushId,
  );
};

const deliverPush = async (ctx: OwnerContext, pushId: string): Promise<PushState> => {
  const row = ctx.db.one<PushRow>("SELECT * FROM email_push_outbox WHERE push_id = ?", pushId);
  if (!row) return "canceled";
  if (row.state !== "pending") return row.state as PushState;
  if (row.next_at > Date.now()) return "pending";
  const accepted = idList(row.accepted);
  const item = readPage(ctx.db, ctx.now).items.find((entry) => entry.id === row.item_id);
  if (!item?.urgent) {
    settlePush(ctx, pushId, "canceled", accepted, row.attempts, row.next_at);
    return "canceled";
  }
  const tokens = livePushTokens(ctx).filter((token) => !accepted.includes(token.token));
  if (tokens.length === 0) {
    const state: PushState = accepted.length > 0 ? "accepted" : "no_phone";
    settlePush(ctx, pushId, state, accepted, row.attempts, row.next_at);
    return state;
  }
  const conversationId = readMainConversationId(ctx.db);
  const data: EmailPushData = { kind: EMAIL_PUSH_KIND, itemId: row.item_id, ...(conversationId ? { conversationId } : {}) };
  const collapse = `email:${row.item_id}`.slice(0, 64);
  const leaseUntil = Date.now() + (PUSH_RETRY_MS[row.attempts] ?? 30 * MIN);
  settlePush(ctx, pushId, "pending", accepted, row.attempts + 1, leaseUntil);
  ctx.jobs.schedule(PUSH_JOB, leaseUntil, {}, { id: PUSH_JOB });
  const { outcomes } = await sendPushTickets(
    ctx,
    tokens,
    tokens.map((token) => ({
      to: token.token,
      title: row.title,
      body: row.body,
      data,
      sound: "default",
      priority: "high",
      ...(token.platform === "android"
        ? { tag: collapse }
        : { threadId: "stella-email", collapseId: collapse, interruptionLevel: "time-sensitive" }),
    })),
  );
  const nowAccepted = [...accepted, ...tokens.filter((_token, index) => outcomes[index] === "accepted").map((token) => token.token)];
  const retrying = outcomes.some((outcome) => outcome === "failed");
  const attempts = row.attempts + 1;
  const delay = PUSH_RETRY_MS[row.attempts];
  const state: PushState = outcomes.every((outcome) => outcome === "disabled")
    ? "disabled"
    : retrying && delay !== undefined
      ? "pending"
      : nowAccepted.length > 0
        ? "accepted"
        : "failed";
  const nextAt = Date.now() + (delay ?? 0);
  settlePush(ctx, pushId, state, nowAccepted, attempts, nextAt);
  if (state === "pending") ctx.jobs.schedule(PUSH_JOB, nextAt, {}, { id: PUSH_JOB });
  if (state === "failed") log("push_failed", { owner: ctx.ownerId.slice(0, 12), attempts });
  return state;
};

const runPushRetry = async (ctx: OwnerContext): Promise<void> => {
  const fence = admit(ctx.db);
  if (!fence) return;
  const due = ctx.db.all<{ push_id: string }>(
    "SELECT push_id FROM email_push_outbox WHERE state = 'pending' AND next_at <= ? ORDER BY next_at ASC LIMIT 20",
    Date.now(),
  );
  for (const row of due) {
    if (!holds(ctx.db, fence)) return;
    await deliverPush(ctx, row.push_id).catch((error: unknown) => log("push_failed", { message: errorText(error) }));
  }
  const next = ctx.db.one<{ at: number | null }>("SELECT MIN(next_at) AS at FROM email_push_outbox WHERE state = 'pending'")?.at;
  if (next && holds(ctx.db, fence)) ctx.jobs.schedule(PUSH_JOB, Math.max(next, Date.now() + 1_000), {}, { id: PUSH_JOB });
};

const pageState = (ctx: Reader): EmailPageState => {
  const state = stateOf(ctx.db);
  const on = state?.enabled === 1;
  const accounts = ctx.db.all<{ email: string }>("SELECT email FROM email_accounts ORDER BY created_at").map((row) => row.email);
  const fake = fakeGmailInboxes(ctx);
  const google = fake.length > 0 ? [] : stellaGoogleAccounts(ctx.db, "gmail");
  const gmailConnected =
    fake.length > 0 ? fake : google.filter((account) => account.connected).map((account) => account.email ?? account.label);
  return {
    enabled: on,
    accounts,
    page: readPage(ctx.db, ctx.now),
    unread: on ? unreadIncoming(ctx.db) : 0,
    ...(on && state?.next_read_at ? { nextReadAt: state.next_read_at } : {}),
    gmailConnected,
    needsReconnect: gmailConnected.length === 0 && (google.length > 0 || composioGmailOnly(ctx.db)),
    rules: rulesOf(ctx.db).map(toRule),
  };
};

type ToolArgs = Record<string, unknown>;

const text = (args: ToolArgs, key: string, max: number): string =>
  typeof args[key] === "string" ? (args[key] as string).trim().slice(0, max) : "";

const accountFor = async (ctx: OwnerContext, wanted: string): Promise<LiveAccount> => {
  const accounts = await liveAccounts(ctx);
  const account = wanted ? accounts.find((entry) => entry.email === wanted.toLowerCase()) : accounts.length === 1 ? accounts[0] : undefined;
  if (account) return account;
  throw new RpcError(
    "NOT_FOUND",
    accounts.length === 0
      ? "No Gmail is connected through Stella."
      : wanted
        ? `${wanted} isn't connected through Stella; connected: ${accounts.map((entry) => entry.email).join(", ")}.`
        : `Say which account: ${accounts.map((entry) => entry.email).join(", ")}.`,
  );
};

const googleFailure = (error: unknown): never => {
  if (error instanceof GoogleApiError) {
    throw new RpcError(
      error.status === 404 ? "NOT_FOUND" : "UNAVAILABLE",
      error.status === 404 ? "That email isn't in this account anymore." : error.message,
    );
  }
  throw error;
};

const attachmentsOf = (row: MailRow): string[] => {
  try {
    return row.attachments ? (JSON.parse(row.attachments) as string[]) : [];
  } catch {
    return [];
  }
};

const toYou = (row: MailRow): string => {
  if (addressesIn(row.to_line).includes(row.account)) return "to you";
  if (addressesIn(row.cc_line).includes(row.account)) return "cc you";
  return "not addressed to you";
};

const inbox = (ctx: OwnerContext, zone: string, full = false): string => {
  const rows = unreadRows(ctx.db);
  const incoming = rows.filter((row) => row.direction === "in");
  const sent = rows.filter((row) => row.direction === "out");
  const rules = new Map(rulesOf(ctx.db).map((rule) => [rule.rule_id, rule] as const));
  const multi = new Set(rows.map((row) => row.account)).size > 1 || ctx.db.all("SELECT email FROM email_accounts").length > 1;
  const page = readPage(ctx.db, ctx.now);
  const since = page.readAt;
  const lines: string[] = [];
  lines.push(
    incoming.length === 0 && sent.length === 0
      ? `No new mail since ${since ? clock(since, zone, true) : "Email was turned on"}.`
      : `${incoming.length} new email${incoming.length === 1 ? "" : "s"}${since ? ` since ${clock(since, zone, true)}` : ""} (times are the user's, ${zone}).`,
  );

  const bySender = new Map<string, MailRow[]>();
  for (const row of incoming) {
    const key = `${row.account}\u0000${row.from_address}`;
    bySender.set(key, [...(bySender.get(key) ?? []), row]);
  }
  const blocks: { at: number; text: string }[] = [];
  const threadRows = new Map<string, MailRow[]>();
  for (const group of bySender.values()) {
    const bulk = group.filter((row) => row.bulk === 1);
    if (bulk.length >= BULK_FOLD) {
      const latest = bulk[bulk.length - 1]!;
      const subjects = [...new Set(bulk.map((row) => row.subject))].reverse().slice(0, 4).map((subject) => `"${subject}"`);
      blocks.push({
        at: latest.received_at,
        text: `- ${latest.from_name || latest.from_address} <${latest.from_address}> ×${bulk.length} (mailing list${multi ? `, ${latest.account}` : ""}) — ${subjects.join(", ")}; latest ${clock(latest.received_at, zone, false)}, thread ${latest.thread_id}`,
      });
      for (const row of group.filter((entry) => entry.bulk !== 1)) threadRows.set(`${row.account}\u0000${row.thread_id}`, [...(threadRows.get(`${row.account}\u0000${row.thread_id}`) ?? []), row]);
    } else {
      for (const row of group) threadRows.set(`${row.account}\u0000${row.thread_id}`, [...(threadRows.get(`${row.account}\u0000${row.thread_id}`) ?? []), row]);
    }
  }
  for (const thread of threadRows.values()) {
    const latest = thread[thread.length - 1]!;
    const flags = [
      toYou(latest),
      latest.bulk === 1 ? "mailing list" : "",
      wroteTo(ctx.db, latest.from_address) > 0 ? "a person they write to" : "",
      latest.woke ? "flagged as not able to wait" : "",
      latest.rule_id && rules.get(latest.rule_id) ? `matches rule ${latest.rule_id}` : "",
    ].filter(Boolean);
    const files = attachmentsOf(latest);
    blocks.push({
      at: latest.received_at,
      text: [
        `- ${clock(latest.received_at, zone, true)} · ${latest.from_name ? `${latest.from_name} <${latest.from_address}>` : latest.from_address} · "${latest.subject}"${thread.length > 1 ? ` (${thread.length} new in thread)` : ""} · ${flags.join(", ")}`,
        `  account ${latest.account} · thread ${latest.thread_id} · message ${latest.message_id}`,
        `  ${latest.snippet ? `"${latest.snippet}"` : "(no text)"}${files.length ? ` · attachments: ${files.join(", ")}` : ""}`,
      ].join("\n"),
    });
  }
  blocks.sort((a, b) => b.at - a.at);
  const shown = blocks.slice(0, INBOX_THREADS_SHOWN);
  if (shown.length > 0) lines.push("", ...shown.map((block) => block.text));
  if (blocks.length > shown.length) lines.push(`(${blocks.length - shown.length} more older threads not listed; search finds them.)`);
  if (sent.length > 0) {
    lines.push("", "The user sent:");
    for (const row of sent.slice(-30).reverse()) {
      lines.push(`- ${clock(row.received_at, zone, true)} to ${row.to_line.slice(0, 160)} · "${row.subject}" · account ${row.account} · thread ${row.thread_id}`);
    }
  }
  const standing = pageAndRules(ctx.db, page);
  if (full || standing.digest !== toldDigest(ctx.db)) {
    lines.push("", standing.text);
    tellDigest(ctx, standing.digest);
  } else {
    lines.push("", `The Email page and the user's email rules are as at your last read (${pageCounts(page)}); email \`page\` with nothing to change shows them.`);
  }
  const readAt = Date.now();
  if (rows.length > 0) {
    const ids = rows.map((row) => row.mail_id);
    for (let index = 0; index < ids.length; index += 200) {
      const chunk = ids.slice(index, index + 200);
      ctx.db.run(`UPDATE email_mail SET read_at = ? WHERE read_at IS NULL AND mail_id IN (${placeholders(chunk.length)})`, readAt, ...chunk);
    }
  }
  if (pageNeverWritten(ctx.db)) writePage(ctx, page);
  markPageRead(ctx, readAt);
  return lines.join("\n");
};

const pageAndRules = (db: OwnerDbReader, page: EmailPage): { text: string; digest: string } => {
  const text = `${rulesText(db)}\n\n${describeEmailPage(page)}`;
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index += 1) hash = ((hash ^ BigInt(text.charCodeAt(index))) * 0x100000001b3n) & 0xffffffffffffffffn;
  return { text, digest: `${text.length}:${hash.toString(16)}` };
};

const toldDigest = (db: OwnerDbReader): string | null =>
  db.one<{ told_digest: string | null }>("SELECT told_digest FROM email_state WHERE id = 1")?.told_digest ?? null;

const tellDigest = (ctx: OwnerContext, digest: string): void => {
  ctx.db.run("UPDATE email_state SET told_digest = ? WHERE id = 1", digest);
};

const pageCounts = (page: EmailPage): string =>
  EMAIL_PAGE_SECTIONS.map((section) => `${page.items.filter((item) => item.section === section).length} ${section}`).join(", ") +
  `, ${page.ignored.count} ignored`;

const readThreadText = async (ctx: OwnerContext, zone: string, args: ToolArgs): Promise<string> => {
  const thread = text(args, "thread", 128);
  if (!thread) throw new RpcError("BAD_REQUEST", "read needs a thread (and its account).");
  const account = await accountFor(ctx, text(args, "account", 320));
  const messages = await gmailReadThread(await account.get(), thread).catch(googleFailure);
  if (!messages || messages.length === 0) throw new RpcError("NOT_FOUND", "That thread isn't in this account anymore.");
  const shown = messages.map((message) => message.id).filter(Boolean);
  if (shown.length > 0) {
    ctx.db.run(
      `UPDATE email_mail SET read_at = ? WHERE account = ? AND read_at IS NULL AND message_id IN (${placeholders(shown.length)})`,
      Date.now(),
      account.email,
      ...shown,
    );
  }
  let budget = THREAD_TEXT_CHARS;
  const parts: string[] = [];
  for (const message of [...messages].reverse()) {
    const body = message.text.slice(0, Math.min(MESSAGE_TEXT_CHARS, Math.max(0, budget)));
    budget -= body.length;
    parts.unshift(
      [
        `${message.draft ? "[draft] " : ""}From ${message.fromName ? `${message.fromName} <${message.fromAddress}>` : message.fromAddress} · ${clock(message.receivedAt, zone, true)} · message ${message.id}`,
        `To: ${message.to}${message.cc ? ` · Cc: ${message.cc}` : ""}`,
        ...(message.attachments.length ? [`Attachments: ${message.attachments.join(", ")}`] : []),
        body || "(earlier text left out)",
      ].join("\n"),
    );
  }
  return [`"${messages[0]!.subject}" · account ${account.email} · thread ${thread}`, "", parts.join("\n\n---\n\n")].join("\n");
};

const searchText = async (ctx: OwnerContext, zone: string, args: ToolArgs): Promise<string> => {
  const query = text(args, "query", 300);
  if (!query) throw new RpcError("BAD_REQUEST", "search needs a query (Gmail search syntax).");
  enforceOwnerRateLimit(ctx.db, ctx.now, "email.search", { count: 60, windowMs: HOUR }, "Too many searches. Try again later.");
  const accounts = await liveAccounts(ctx);
  if (accounts.length === 0) throw new RpcError("NOT_FOUND", "No Gmail is connected through Stella.");
  const wanted = text(args, "account", 320).toLowerCase();
  const found = (
    await Promise.all(
      accounts
        .filter((account) => !wanted || account.email === wanted)
        .map(async (account) => {
          try {
            return (await gmailSearch(await account.get(), query, SEARCH_PER_ACCOUNT)).map((mail) => ({ ...mail, account: account.email }));
          } catch (error) {
            log("search_failed", { message: errorText(error) });
            return [];
          }
        }),
    )
  )
    .flat()
    .sort((a, b) => b.receivedAt - a.receivedAt)
    .slice(0, SEARCH_SHOWN);
  if (found.length === 0) return `Nothing matches ${JSON.stringify(query)}.`;
  return [
    `${found.length} match${found.length === 1 ? "" : "es"} for ${JSON.stringify(query)}, newest first:`,
    ...found.map(
      (mail) =>
        `- ${clock(mail.receivedAt, zone, true)} · ${mail.fromName || mail.fromAddress} · "${mail.subject}"${mail.labelIds.includes("UNREAD") ? " · unread" : ""}${mail.labelIds.includes("INBOX") ? "" : " · archived"}\n  account ${mail.account} · thread ${mail.threadId} · message ${mail.id}\n  "${mail.snippet}"`,
    ),
  ].join("\n");
};

const header = (headers: unknown, name: string): string => {
  if (!Array.isArray(headers)) return "";
  const found = headers.find(
    (entry) => entry && typeof entry === "object" && String((entry as Record<string, unknown>).name).toLowerCase() === name.toLowerCase(),
  ) as Record<string, unknown> | undefined;
  return typeof found?.value === "string" ? found.value : "";
};

const sameText = (text: string): string => text.replace(/\r/gu, "").replace(/\s+/gu, " ").trim();

type ReplyTarget = { sender: string; others: string[]; subject: string; threadId: string };

const replyTarget = async (get: Fetcher, account: string, messageId: string, all: boolean): Promise<ReplyTarget> => {
  const original = (await get(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=metadata&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`,
  )) as Record<string, unknown>;
  const headers = original.payload && typeof original.payload === "object" ? (original.payload as Record<string, unknown>).headers : undefined;
  const sender = header(headers, "Reply-To") || header(headers, "From");
  const others = all
    ? [...new Set([...addressesIn(header(headers, "To")), ...addressesIn(header(headers, "Cc"))])].filter(
        (address) => address !== account && address !== parseAddress(sender).address,
      )
    : [];
  return { sender, others, subject: header(headers, "Subject"), threadId: typeof original.threadId === "string" ? original.threadId : "" };
};

const replyInput = (target: ReplyTarget, body: string, messageId: string): Record<string, unknown> => ({
  to: [target.sender],
  ...(target.others.length ? { cc: target.others } : {}),
  subject: /^re:/iu.test(target.subject.trim()) ? target.subject : `Re: ${target.subject}`,
  body,
  reply_to_message_id: messageId,
});

const replyArgs = (args: ToolArgs, mode: "send" | "draft"): { messageId: string; body: string } => {
  const messageId = text(args, "message", 128);
  const body = typeof args.body === "string" ? args.body.trim().slice(0, 20_000) : "";
  if (!messageId || !body) throw new RpcError("BAD_REQUEST", `${mode} needs the message it answers and a body.`);
  return { messageId, body };
};

const draftReply = async (ctx: OwnerContext, args: ToolArgs): Promise<string> => {
  const { messageId, body } = replyArgs(args, "draft");
  enforceOwnerRateLimit(ctx.db, ctx.now, "email.mail.reply", { count: 30, windowMs: HOUR }, "Too many emails sent. Try again later.");
  const account = await accountFor(ctx, text(args, "account", 320));
  const get = await account.get();
  try {
    const target = await replyTarget(get, account.email, messageId, args.all === true);
    const result = (await runGoogleAction(get, "gmail", "GMAIL_CREATE_DRAFT", replyInput(target, body, messageId))) as Record<string, unknown>;
    const draftId = typeof result.id === "string" ? result.id : "";
    const message = result.message && typeof result.message === "object" ? (result.message as Record<string, unknown>) : {};
    if (draftId && typeof message.id === "string") {
      ctx.db.run(
        `INSERT INTO email_drafts (account, draft_id, message_id, body_hash, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (account, draft_id) DO UPDATE SET message_id = excluded.message_id, body_hash = excluded.body_hash`,
        account.email,
        draftId,
        message.id,
        await sha256Hex(sameText(body)),
        ctx.now,
      );
    }
    log("drafted", { owner: ctx.ownerId.slice(0, 12) });
    return `Saved a draft in ${account.email} to ${[target.sender, ...target.others].join(", ")}, in the thread (draft ${draftId}).`;
  } catch (error) {
    return googleFailure(error);
  }
};

type SendClaim =
  | { kind: "claimed"; startedAt: number; uncertain: boolean; ownDraft: string }
  | { kind: "sent"; at: number }
  | { kind: "unknown" }
  | { kind: "busy" };

/**
 * One send per approved reply. Every send goes out with drafts.send, so after an unconfirmed try the draft says
 * what happened: still there means not sent.
 */
const claimSend = (ctx: OwnerContext, intent: { id: string; account: string; messageId: string; draftId: string }): SendClaim => {
  const now = Date.now();
  ctx.db.run("DELETE FROM email_sends WHERE started_at < ?", now - SEND_KEEP_MS);
  const row = ctx.db.one<{ state: string; started_at: number; finished_at: number | null; draft_id: string | null }>(
    "SELECT state, started_at, finished_at, draft_id FROM email_sends WHERE intent_id = ?",
    intent.id,
  );
  if (row?.state === "sent") return { kind: "sent", at: row.finished_at ?? row.started_at };
  if (row?.state === "unknown") return { kind: "unknown" };
  if (row && now - row.started_at < SEND_LEASE_MS) return { kind: "busy" };
  if (row) {
    ctx.db.run("UPDATE email_sends SET started_at = ? WHERE intent_id = ?", now, intent.id);
    return { kind: "claimed", startedAt: now, uncertain: true, ownDraft: intent.draftId ? "" : (row.draft_id ?? "") };
  }
  ctx.db.run(
    "INSERT INTO email_sends (intent_id, account, message_id, draft_id, state, started_at) VALUES (?, ?, ?, ?, 'sending', ?)",
    intent.id,
    intent.account,
    intent.messageId,
    intent.draftId || null,
    now,
  );
  return { kind: "claimed", startedAt: now, uncertain: false, ownDraft: "" };
};

const settleSend = (ctx: OwnerContext, intentId: string, startedAt: number, state: "sent" | "unknown", sentId = ""): void => {
  ctx.db.run(
    "UPDATE email_sends SET state = ?, finished_at = ?, sent_id = ? WHERE intent_id = ? AND started_at = ?",
    state,
    Date.now(),
    sentId || null,
    intentId,
    startedAt,
  );
};

const releaseSend = (ctx: OwnerContext, intentId: string, startedAt: number): void => {
  ctx.db.run("DELETE FROM email_sends WHERE intent_id = ? AND started_at = ? AND state = 'sending'", intentId, startedAt);
};

/** Whether the thread holds this reply as sent mail. */
const sentInThread = async (get: Fetcher, threadId: string, body: string): Promise<boolean> => {
  if (!threadId) return false;
  const wanted = sameText(body).slice(0, 500);
  const messages = (await gmailReadThread(get, threadId)) ?? [];
  return messages.some((message) => message.sent && !message.draft && sameText(message.text).startsWith(wanted));
};

const definitelyRejected = (error: unknown): boolean =>
  error instanceof GoogleApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;

const createDraft = async (get: Fetcher, input: Record<string, unknown>): Promise<{ draftId: string; messageId: string }> => {
  const result = (await runGoogleAction(get, "gmail", "GMAIL_CREATE_DRAFT", input)) as Record<string, unknown>;
  const message = result.message && typeof result.message === "object" ? (result.message as Record<string, unknown>) : {};
  return { draftId: typeof result.id === "string" ? result.id : "", messageId: typeof message.id === "string" ? message.id : "" };
};

const sendReply = async (ctx: OwnerContext, args: ToolArgs): Promise<string> => {
  const { messageId, body } = replyArgs(args, "send");
  enforceOwnerRateLimit(ctx.db, ctx.now, "email.mail.reply", { count: 30, windowMs: HOUR }, "Too many emails sent. Try again later.");
  const account = await accountFor(ctx, text(args, "account", 320));
  const draftId = text(args, "draft", 128);
  const all = args.all === true;
  const bodyHash = await sha256Hex(sameText(body));
  const intentId = await sha256Hex(JSON.stringify([account.email, messageId, draftId, bodyHash, all]));
  const get = await account.get();
  const claim = claimSend(ctx, { id: intentId, account: account.email, messageId, draftId });
  if (claim.kind === "sent") {
    return `Already sent from ${account.email} (${new Date(claim.at).toISOString()}); not sent again.`;
  }
  if (claim.kind === "unknown") {
    return "Not sent again: an earlier try of this reply may have gone out and Gmail can't confirm it either way. Check the thread with the user; to send it anyway, draft it and send that draft.";
  }
  if (claim.kind === "busy") {
    throw new RpcError("CONFLICT", "This reply is being sent right now; it is not sent twice. Check the thread in a minute.");
  }
  let ownDraft = claim.ownDraft;
  try {
    const target = await replyTarget(get, account.email, messageId, all);
    const recipients = [target.sender, ...target.others].join(", ");
    const sendingDraft = draftId || ownDraft;
    if (sendingDraft) {
      const draft = await gmailGetDraft(get, sendingDraft);
      if (!draft) {
        if (await sentInThread(get, target.threadId, body)) {
          settleSend(ctx, intentId, claim.startedAt, "sent");
          return `Already sent from ${account.email} to ${recipients}; the earlier try went through, so it was not sent again.`;
        }
        if (draftId) {
          releaseSend(ctx, intentId, claim.startedAt);
          return `Nothing was sent: draft ${draftId} isn't in ${account.email} anymore (sent or deleted in Gmail). Check the thread, and draft the reply again if it still needs one.`;
        }
        settleSend(ctx, intentId, claim.startedAt, "unknown");
        return "Not sent again: an earlier try of this reply may have gone out (its draft left Gmail) and the thread doesn't show it yet. Check the thread with the user before sending anything.";
      }
      if (draftId) {
        const made = ctx.db.one<{ message_id: string; body_hash: string }>(
          "SELECT message_id, body_hash FROM email_drafts WHERE account = ? AND draft_id = ?",
          account.email,
          draftId,
        );
        const unchanged =
          (!made || (made.message_id === draft.messageId && made.body_hash === bodyHash)) && sameText(draft.text) === sameText(body);
        if (!unchanged) {
          releaseSend(ctx, intentId, claim.startedAt);
          return [
            `Nothing was sent: Gmail draft ${draftId} no longer matches the reply the user approved (it was changed in Gmail, or the text differs). It stays in Gmail as it is. It now reads:`,
            sameText(draft.text).slice(0, 2_000) || "(empty)",
            "Ask the user which version to send.",
          ].join("\n");
        }
      }
    } else {
      const created = await createDraft(get, replyInput(target, body, messageId));
      if (!created.draftId) throw new Error("Gmail saved the reply without a draft id.");
      ownDraft = created.draftId;
      ctx.db.run(
        "UPDATE email_sends SET draft_id = ? WHERE intent_id = ? AND started_at = ?",
        ownDraft,
        intentId,
        claim.startedAt,
      );
    }
    let sentId: string;
    try {
      sentId = (await gmailSendDraft(get, draftId || ownDraft)).id;
    } catch (error) {
      if (!draftId || !(error instanceof GoogleApiError) || error.status !== 404) throw error;
      releaseSend(ctx, intentId, claim.startedAt);
      return `Nothing was sent: draft ${draftId} left ${account.email} just now (sent or deleted in Gmail). Check the thread.`;
    }
    if (draftId) ctx.db.run("DELETE FROM email_drafts WHERE account = ? AND draft_id = ?", account.email, draftId);
    settleSend(ctx, intentId, claim.startedAt, "sent", sentId);
    log("sent", { owner: ctx.ownerId.slice(0, 12) });
    return `Sent from ${account.email} to ${recipients}, in the thread.`;
  } catch (error) {
    if (definitelyRejected(error)) {
      if (ownDraft) await gmailDeleteDraft(get, ownDraft).catch(() => undefined);
      releaseSend(ctx, intentId, claim.startedAt);
      return googleFailure(error);
    }
    log("send_uncertain", { owner: ctx.ownerId.slice(0, 12), message: errorText(error) });
    throw new RpcError(
      "UNAVAILABLE",
      "Gmail didn't confirm the send, so it may or may not have gone out. Sending the same reply again checks Gmail first and never sends it twice.",
    );
  }
};

const archive = async (ctx: OwnerContext, args: ToolArgs): Promise<string> => {
  const threads = Array.isArray(args.threads) ? args.threads.slice(0, 100) : [];
  if (threads.length === 0) throw new RpcError("BAD_REQUEST", "archive needs threads: [{ account, thread }].");
  enforceOwnerRateLimit(ctx.db, ctx.now, "email.archive", { count: 200, windowMs: HOUR }, "Too many changes. Try again later.");
  const back = args.undo === true;
  const accounts = await liveAccounts(ctx);
  let done = 0;
  const failed: string[] = [];
  for (const entry of threads) {
    const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const thread = typeof record.thread === "string" ? record.thread.trim() : "";
    const accountEmail = typeof record.account === "string" ? record.account.trim().toLowerCase() : "";
    const account = accounts.find((candidate) => candidate.email === accountEmail) ?? (accounts.length === 1 ? accounts[0] : undefined);
    if (!thread || !account) {
      failed.push(thread || "(missing thread)");
      continue;
    }
    try {
      await gmailSetThreadInbox(await account.get(), thread, back);
      done += 1;
    } catch (error) {
      failed.push(`${thread} (${errorText(error)})`);
    }
  }
  return `${back ? "Put back in the inbox" : "Archived"}: ${done} thread${done === 1 ? "" : "s"}.${failed.length ? ` Not done: ${failed.join(", ")}.` : ""}`;
};

type DraftRef = { draftId: string; accounts: string[] | null };

const draftRefs = (page: EmailPage): DraftRef[] =>
  page.items.flatMap((item) => {
    if (!item.draftId) return [];
    const accounts = [...new Set((item.threads ?? []).map((thread) => thread.account))];
    return [{ draftId: item.draftId, accounts: accounts.length > 0 ? accounts : null }];
  });

const sharesAccount = (a: string[] | null, b: string[] | null): boolean =>
  a === null || b === null || a.some((account) => b.includes(account));

const referenced = (page: EmailPage, account: string, draftId: string): boolean =>
  draftRefs(page).some((ref) => ref.draftId === draftId && sharesAccount(ref.accounts, [account]));

/**
 * A draft that is already being deleted, or was, can't come back onto the page; one still only queued for
 * deletion is kept instead.
 */
const reattachDrafts = (ctx: OwnerContext, before: EmailPage, update: EmailPageUpdate): string[] => {
  const problems: string[] = [];
  for (const raw of update.items ?? []) {
    const record = raw as Record<string, unknown>;
    const draftId = typeof record.draftId === "string" ? record.draftId.trim() : "";
    if (!draftId) continue;
    const prior = before.items.find((item) => item.id === record.id);
    const threads = Array.isArray(record.threads) ? record.threads : (prior?.threads ?? []);
    const accounts = [
      ...new Set(
        threads.flatMap((thread) =>
          thread && typeof thread === "object" && typeof (thread as Record<string, unknown>).account === "string"
            ? [String((thread as Record<string, unknown>).account).trim().toLowerCase()]
            : [],
        ),
      ),
    ];
    const rows = ctx.db
      .all<{ account: string; state: string }>("SELECT account, state FROM email_draft_cleanup WHERE draft_id = ?", draftId)
      .filter((row) => accounts.length === 0 || accounts.includes(row.account));
    if (rows.some((row) => row.state !== "pending")) {
      record.draftId = null;
      record.draft = null;
      problems.push(`Draft ${draftId} was already deleted from Gmail, so item ${String(record.id)} no longer offers it; draft the reply again if it still needs one.`);
      continue;
    }
    for (const row of rows) ctx.db.run("DELETE FROM email_draft_cleanup WHERE account = ? AND draft_id = ?", row.account, draftId);
  }
  return problems;
};

/** Drafts the page stopped pointing to, by account and draft id; a draft still referenced by any item stays. */
const queueDraftCleanup = (ctx: OwnerContext, before: EmailPage, after: EmailPage, live: readonly string[]): void => {
  for (const ref of draftRefs(before)) {
    for (const account of ref.accounts ?? live) {
      if (referenced(after, account, ref.draftId)) continue;
      ctx.db.run(
        `INSERT INTO email_draft_cleanup (account, draft_id, state, updated_at) VALUES (?, ?, 'pending', ?)
         ON CONFLICT (account, draft_id) DO NOTHING`,
        account,
        ref.draftId,
        ctx.now,
      );
    }
  }
};

const runDraftCleanup = async (ctx: OwnerContext): Promise<void> => {
  const fence = admit(ctx.db);
  if (!fence) return;
  const pending = ctx.db.all<{ account: string; draft_id: string; attempts: number }>(
    "SELECT account, draft_id, attempts FROM email_draft_cleanup WHERE state = 'pending' ORDER BY updated_at ASC LIMIT 20",
  );
  if (pending.length === 0) return;
  const live = await liveAccounts(ctx).catch(() => [] as LiveAccount[]);
  for (const row of pending) {
    if (!holds(ctx.db, fence)) return;
    const claimed = ctx.db.one<{ state: string }>(
      "SELECT state FROM email_draft_cleanup WHERE account = ? AND draft_id = ?",
      row.account,
      row.draft_id,
    );
    if (claimed?.state !== "pending") continue;
    const account = live.find((entry) => entry.email === row.account);
    if (!account || referenced(readPage(ctx.db, ctx.now), row.account, row.draft_id)) {
      ctx.db.run("DELETE FROM email_draft_cleanup WHERE account = ? AND draft_id = ?", row.account, row.draft_id);
      continue;
    }
    ctx.db.run(
      "UPDATE email_draft_cleanup SET state = 'deleting', updated_at = ? WHERE account = ? AND draft_id = ?",
      Date.now(),
      row.account,
      row.draft_id,
    );
    let state: "deleted" | "pending" | "dropped" = "deleted";
    try {
      await gmailDeleteDraft(await account.get(), row.draft_id);
    } catch (error) {
      if (!(error instanceof GoogleApiError && error.status === 404)) {
        state = row.attempts + 1 >= DRAFT_DELETE_ATTEMPTS ? "dropped" : "pending";
        log("draft_delete_failed", { message: errorText(error) });
      }
    }
    if (state === "dropped") {
      ctx.db.run("DELETE FROM email_draft_cleanup WHERE account = ? AND draft_id = ?", row.account, row.draft_id);
    } else {
      ctx.db.run(
        "UPDATE email_draft_cleanup SET state = ?, attempts = attempts + ?, updated_at = ? WHERE account = ? AND draft_id = ?",
        state,
        state === "pending" ? 1 : 0,
        Date.now(),
        row.account,
        row.draft_id,
      );
    }
  }
  if (holds(ctx.db, fence) && ctx.db.one("SELECT 1 AS waiting FROM email_draft_cleanup WHERE state = 'pending' LIMIT 1")) {
    ctx.jobs.schedule(DRAFTS_JOB, Date.now() + 5 * MIN, {}, { id: DRAFTS_JOB });
  }
};

const pushLine = (states: PushState[]): string => {
  if (states.length === 0) return "";
  const count = (state: PushState) => states.filter((entry) => entry === state).length;
  const parts = [
    count("accepted") ? `${count("accepted")} urgent sent to their phone` : "",
    count("pending") ? `${count("pending")} urgent not delivered to their phone yet (retrying)` : "",
    count("no_phone") ? `${count("no_phone")} urgent not sent: no phone has notifications on` : "",
    count("failed") ? `${count("failed")} urgent couldn't be sent to their phone` : "",
    count("disabled") ? `${count("disabled")} urgent not sent: phone notifications aren't set up on this server` : "",
  ].filter(Boolean);
  return parts.length ? ` ${parts.join("; ")}.` : "";
};

const updatePage = async (ctx: OwnerContext, fence: Fence, args: ToolArgs): Promise<string> => {
  if (!Array.isArray(args.items) && !Array.isArray(args.remove) && !(args.ignored && typeof args.ignored === "object")) {
    const standing = pageAndRules(ctx.db, readPage(ctx.db, ctx.now));
    tellDigest(ctx, standing.digest);
    return standing.text;
  }
  const live = (await liveAccounts(ctx).catch(() => [] as LiveAccount[])).map((account) => account.email);
  hold(ctx, fence);
  const update: EmailPageUpdate = {
    ...(Array.isArray(args.items) ? { items: (args.items as EmailPageUpdate["items"])!.map((item) => ({ ...item })) } : {}),
    ...(Array.isArray(args.remove) ? { remove: (args.remove as unknown[]).filter((id): id is string => typeof id === "string") } : {}),
    ...(args.ignored && typeof args.ignored === "object" ? { ignored: args.ignored as EmailPageUpdate["ignored"] } : {}),
  };
  const before = readPage(ctx.db, ctx.now);
  const draftProblems = reattachDrafts(ctx, before, update);
  const { page, problems, newlyUrgent } = applyEmailPageUpdate(before, update, ctx.now);
  for (const item of page.items) {
    const times = (item.threads ?? []).map(
      (thread) =>
        ctx.db.one<{ at: number | null }>(
          "SELECT MAX(received_at) AS at FROM email_mail WHERE account = ? AND thread_id = ? AND direction = 'in'",
          thread.account,
          thread.thread,
        )?.at ?? 0,
    );
    const newest = Math.max(0, ...times);
    if (newest > 0) item.mailAt = newest;
  }
  writePage(ctx, page);
  const pushes = newlyUrgent.map((item) => queueUrgentPush(ctx, item));
  queueDraftCleanup(ctx, before, page, live);
  tellDigest(ctx, pageAndRules(ctx.db, page).digest);
  await runDraftCleanup(ctx);
  const states: PushState[] = [];
  for (const pushId of pushes) {
    states.push(
      await deliverPush(ctx, pushId).catch((error: unknown) => {
        log("push_failed", { message: errorText(error) });
        ctx.jobs.schedule(PUSH_JOB, Date.now() + PUSH_RETRY_MS[0], {}, { id: PUSH_JOB });
        return "pending" as const;
      }),
    );
  }
  const needs = page.items.filter((item) => item.section === "needs_you").length;
  return [`Updated the Email page: ${needs} need${needs === 1 ? "s" : ""} the user.${pushLine(states)}`, ...draftProblems, ...problems].join("\n");
};

const ruleAction = (ctx: OwnerContext, args: ToolArgs): string => {
  ensureState(ctx);
  const op = text(args, "op", 16) || "list";
  if (op === "add") {
    const words = text(args, "text", 500);
    const when = text(args, "when", 400);
    const kind = text(args, "kind", 16);
    if (!words || !when || !["wake", "act", "ignore"].includes(kind)) {
      throw new RpcError("BAD_REQUEST", "Adding a rule needs text (their words), when (which emails) and kind (wake, act or ignore).");
    }
    if ((ctx.db.one<{ count: number }>("SELECT COUNT(*) AS count FROM email_rules")?.count ?? 0) >= RULES_MAX) {
      throw new RpcError("CONFLICT", `There are already ${RULES_MAX} email rules; remove one first.`);
    }
    const id = ruleId();
    ctx.db.run(
      "INSERT INTO email_rules (rule_id, text, match_text, action, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      words,
      when,
      kind,
      ctx.now,
    );
    return `Saved rule ${id}.\n${rulesText(ctx.db)}`;
  }
  if (op === "remove") {
    const id = text(args, "rule", 64);
    ctx.db.run("DELETE FROM email_rules WHERE rule_id = ?", id);
    return `Removed rule ${id}.\n${rulesText(ctx.db)}`;
  }
  if (op === "note") {
    const note = text(args, "note", 800).replace(/\s+/gu, " ");
    ctx.db.run("UPDATE email_state SET note = ?, updated_at = ? WHERE id = 1", note, ctx.now);
    return rulesText(ctx.db);
  }
  return rulesText(ctx.db);
};

const emailTool = async (ctx: OwnerContext, raw: unknown): Promise<{ text: string }> => {
  const args = (raw && typeof raw === "object" ? raw : {}) as ToolArgs;
  const action = text(args, "action", 32);
  const snapshot = await ctx.host.snapshot();
  const zone = zoneOf(ctx, snapshot);
  if (action === "rules") return { text: ruleAction(ctx, args) };
  if (action === "search") return { text: await searchText(ctx, zone, args) };
  if (action === "read") return { text: await readThreadText(ctx, zone, args) };
  if (action === "draft") return { text: await draftReply(ctx, args) };
  if (action === "send") return { text: await sendReply(ctx, args) };
  if (action === "archive") return { text: await archive(ctx, args) };
  const fence = admit(ctx.db);
  if (!fence) {
    throw new RpcError(
      "CONFLICT",
      "Email isn't on. The user turns it on from the Email tab (it needs Gmail connected through Stella); search, read, draft and send work without it.",
    );
  }
  try {
    if (action === "inbox") {
      await runSync(ctx, {}).catch((error: unknown) => {
        if (error instanceof StaleEmailRun) throw error;
        log("sync_failed", { owner: ctx.ownerId.slice(0, 12), message: errorText(error) });
      });
      hold(ctx, fence);
      return { text: inbox(ctx, zone, args.full === true) };
    }
    if (action === "page") return { text: await updatePage(ctx, fence, args) };
  } catch (error) {
    if (error instanceof StaleEmailRun) throw new RpcError("CONFLICT", "Email was turned off while this ran, so nothing changed.");
    throw error;
  }
  if (action === "off") {
    await setEnabled(ctx, { enabled: false });
    return { text: "Email is off: Stella no longer reads the mail on her own, and the page is cleared." };
  }
  throw new RpcError("BAD_REQUEST", "action must be inbox, read, search, draft, send, archive, page, rules or off.");
};

const OWN_JOBS = [TICK_JOB, READ_JOB, WAKE_JOB, GATE_JOB, PUSH_JOB, DRAFTS_JOB, ...RETIRED_JOBS];

/** Tables that hold only what Email reads and keeps while it is on. */
const PROJECTION_TABLES = [
  "email_mail",
  "email_page",
  "email_accounts",
  "email_people",
  "email_items",
  "email_matters",
  "email_log",
  "email_sync_queue",
  "email_gate_claims",
  "email_wakes",
  "email_push_outbox",
  "email_draft_cleanup",
];

const setEnabled = async (ctx: OwnerContext, args: { enabled: boolean }): Promise<EmailPageState> => {
  ensureState(ctx);
  const snapshot = await ctx.host.snapshot();
  ctx.db.run("UPDATE email_state SET plan = ? WHERE id = 1", snapshot.plan);
  if (!args.enabled) {
    const accountJobs = ctx.db.all<{ email: string }>("SELECT email FROM email_accounts").map((row) => `${SYNC_JOB}:${row.email}`);
    ctx.db.run(
      "UPDATE email_state SET enabled = 0, generation = generation + 1, next_read_at = NULL, page_read_at = NULL, updated_at = ? WHERE id = 1",
      ctx.now,
    );
    for (const job of [...OWN_JOBS, ...accountJobs]) ctx.jobs.cancel(job);
    for (const table of PROJECTION_TABLES) ctx.db.run(`DELETE FROM ${table}`);
    const off = generationOf(ctx.db);
    const accounts = await liveAccounts(ctx).catch(() => []);
    for (const account of accounts) {
      if (enabled(ctx.db) || generationOf(ctx.db) !== off) break;
      await indexWatch(ctx, account.email, false).catch(() => undefined);
      if (!(await watchedElsewhere(ctx, account.email))) await gmailStopWatch(await account.get()).catch(() => undefined);
    }
    return pageState(ctx);
  }
  const live = await liveAccounts(ctx);
  if (live.length === 0) throw new RpcError("CONFLICT", "Connect Gmail through Stella first.");
  if (enabled(ctx.db)) return pageState(ctx);
  ctx.db.run("UPDATE email_state SET enabled = 1, generation = generation + 1, updated_at = ? WHERE id = 1", ctx.now);
  scheduleTick(ctx, 0);
  return pageState(ctx);
};

const changed = async (ctx: OwnerContext, payload: unknown): Promise<{ ok: true }> => {
  if (!enabled(ctx.db)) return { ok: true };
  const account = payload && typeof payload === "object" ? String((payload as Record<string, unknown>).account ?? "").toLowerCase() : "";
  if (!account || !ctx.db.one("SELECT 1 AS present FROM email_accounts WHERE email = ?", account)) return { ok: true };
  ctx.jobs.schedule(SYNC_JOB, ctx.now, { account }, { id: `${SYNC_JOB}:${account}` });
  return { ok: true };
};

const connectedAccounts = (db: OwnerDbReader): string[] =>
  enabled(db) ? db.all<{ email: string }>("SELECT email FROM email_accounts ORDER BY created_at").map((row) => row.email) : [];

const runningEmailDomain = {
  name: "email",
  migrations: [
    EMAIL_MIGRATION,
    EMAIL_DIGESTS_MIGRATION,
    EMAIL_BRIEF_MIGRATION,
    EMAIL_BRIEFINGS_MIGRATION,
    EMAIL_TODAY_MIGRATION,
    EMAIL_OWN_KEY_MIGRATION,
    EMAIL_STELLA_MIGRATION,
    EMAIL_TOLD_MIGRATION,
    FAKE_GMAIL_MIGRATION,
    EMAIL_DROP_OLD_DIGEST_MIGRATION,
    EMAIL_RELIABILITY_MIGRATION,
  ],
  calls: {
    "email.setEnabled": {
      scope: "owner",
      parse: object({ enabled: boolean() }),
      handler: setEnabled,
    },
    "email.tool": {
      scope: "owner",
      parse: (value: unknown, path?: string) => {
        const parsed = json({ maxBytes: 64 * 1024 })(value, path);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new RpcError("BAD_REQUEST", "Email tool arguments must be an object.");
        return parsed as Record<string, unknown>;
      },
      handler: emailTool,
    },
  },
  views: {
    "email.page": {
      parse: empty(),
      read: (ctx) => pageState(ctx),
    },
    "email.accounts": {
      parse: empty(),
      read: (ctx) => ({ accounts: connectedAccounts(ctx.db) }),
    },
  },
  internal: {
    "email.changed": changed,
    "email.tool": emailTool,
    "email.connected": (ctx: OwnerContext) => ({ accounts: connectedAccounts(ctx.db) }),
    "email.testImport": async (ctx: OwnerContext, raw: unknown) => {
      const args = (raw && typeof raw === "object" ? raw : {}) as ToolArgs;
      const message = typeof args.raw === "string" ? args.raw : "";
      if (!message) throw new RpcError("BAD_REQUEST", "testImport needs raw.");
      const fake = fakeGmailInboxes(ctx);
      const wanted = text(args, "account", 320).toLowerCase() || (fake.length === 1 ? fake[0]! : "");
      if (!fake.includes(wanted)) {
        throw new RpcError("CONFLICT", `Test mail goes only into a fake inbox (fakeInbox first); fake inboxes: ${fake.join(", ") || "none"}.`);
      }
      const bytes = new TextEncoder().encode(message.replace(/\r?\n/gu, "\r\n"));
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const encoded = btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
      const result = (await fakeGmailFetcher(ctx.db, wanted, () => ctx.now)(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/import",
        { method: "POST", body: { raw: encoded, labelIds: ["INBOX", "UNREAD"] } },
      )) as { id?: string; threadId?: string };
      if (enabled(ctx.db)) ctx.jobs.schedule(SYNC_JOB, ctx.now, { account: wanted }, { id: `${SYNC_JOB}:${wanted}` });
      return { id: result.id ?? null, threadId: result.threadId ?? null, account: wanted };
    },
    "email.testFakeInbox": (ctx: OwnerContext, raw: unknown) => {
      if (!fakeGmailEnabled(ctx.env)) throw new RpcError("FORBIDDEN", "Fake inboxes exist only where test accounts are on.");
      const args = (raw && typeof raw === "object" ? raw : {}) as ToolArgs;
      const email = text(args, "email", 120).toLowerCase();
      if (!new RegExp(`^[a-z0-9._-]+@${FAKE_GMAIL_DOMAIN.replace(/\./gu, "\\.")}$`, "u").test(email)) {
        throw new RpcError("BAD_REQUEST", `A fake inbox is <name>@${FAKE_GMAIL_DOMAIN}.`);
      }
      if (args.forgetGoogle === true) forgetStellaGoogleAccountsForTest(ctx.db);
      if (args.remove === true) removeFakeGmailInbox(ctx.db, email);
      else addFakeGmailInbox(ctx.db, email, ctx.now);
      if (enabled(ctx.db)) scheduleTick(ctx, 0);
      return { inboxes: fakeGmailInboxes(ctx), googleAccounts: stellaGoogleAccounts(ctx.db, "gmail").length };
    },
    "email.testFakeList": (ctx: OwnerContext, raw: unknown) => {
      const args = (raw && typeof raw === "object" ? raw : {}) as ToolArgs;
      const email = text(args, "email", 120).toLowerCase();
      if (!fakeGmailInboxes(ctx).includes(email)) throw new RpcError("NOT_FOUND", `${email} isn't a fake inbox here.`);
      return { messages: fakeGmailList(ctx.db, email) };
    },
    "email.readNow": async (ctx: OwnerContext) => {
      if (!enabled(ctx.db)) return { started: false };
      ctx.jobs.schedule(READ_JOB, ctx.now, {}, { id: READ_JOB });
      return { started: true };
    },
  },
  jobs: {
    [SYNC_JOB]: { run: quietlyIfStale((ctx, payload: unknown) => runSync(ctx, payload)), maxAttempts: 3 },
    [TICK_JOB]: { run: quietlyIfStale((ctx) => runTick(ctx)), maxAttempts: 2 },
    [READ_JOB]: { run: quietlyIfStale((ctx) => runRead(ctx)), maxAttempts: 2 },
    [WAKE_JOB]: { run: quietlyIfStale((ctx) => runWake(ctx)), maxAttempts: 2 },
    [GATE_JOB]: { run: quietlyIfStale((ctx) => runGateRetry(ctx)), maxAttempts: 2 },
    [PUSH_JOB]: { run: quietlyIfStale((ctx) => runPushRetry(ctx)), maxAttempts: 2 },
    [DRAFTS_JOB]: { run: quietlyIfStale((ctx) => runDraftCleanup(ctx)), maxAttempts: 2 },
  },
  purge: async (ctx) => {
    for (const job of OWN_JOBS) ctx.jobs.cancel(job);
    const addresses = ctx.db.all<{ email: string }>("SELECT email FROM email_accounts");
    for (const { email } of addresses) await indexWatch(ctx, email, false).catch(() => undefined);
    for (const table of [
      ...PROJECTION_TABLES,
      "email_drafts",
      "email_sends",
      "email_briefings",
      "email_rules",
      "email_senders",
      "email_corrections",
      "email_state",
      "email_fake_messages",
      "email_fake_inboxes",
    ]) {
      ctx.db.run(`DELETE FROM ${table}`);
    }
    return { pending: false };
  },
} satisfies OwnerDomain;

const unavailable = (): never => {
  throw new RpcError("NOT_FOUND", "Email isn't available.");
};

type LooseCall = { handler: (ctx: OwnerContext, args: unknown) => unknown };
type LooseView = { parse: unknown; read: (ctx: OwnerViewContext, args: unknown) => unknown };

const gateEmailDomain = (domain: typeof runningEmailDomain): OwnerDomain => {
  const on = (value: unknown): boolean => emailFeatureOnFor(value);
  const calls: Record<string, LooseCall> = {};
  for (const [name, def] of Object.entries(domain.calls as unknown as Record<string, LooseCall>)) {
    calls[name] = { ...def, handler: (ctx, args) => (on(ctx.env) ? def.handler(ctx, args) : unavailable()) };
  }
  const views: Record<string, LooseView> = {
    "email.available": { parse: empty(), read: (ctx) => ({ available: on(ctx.env) }) },
    "email.accounts": { parse: empty(), read: (ctx) => (on(ctx.env) ? domain.views["email.accounts"].read(ctx) : { accounts: [] }) },
  };
  for (const [name, def] of Object.entries(domain.views as unknown as Record<string, LooseView>)) {
    if (views[name]) continue;
    views[name] = { ...def, read: (ctx, args) => (on(ctx.env) ? def.read(ctx, args) : unavailable()) };
  }
  const internal: Record<string, InternalDef> = {};
  for (const [name, run] of Object.entries(domain.internal as Record<string, InternalDef>)) {
    internal[name] = (ctx, args) =>
      on(ctx.env) ? run(ctx, args) : name === "email.changed" ? { ok: true } : name === "email.connected" ? { accounts: [] } : unavailable();
  }
  const jobs: Record<string, JobDef> = {};
  for (const [name, def] of Object.entries(domain.jobs as Record<string, JobDef>)) {
    jobs[name] = { ...def, run: (ctx, payload) => (on(ctx.env) ? def.run(ctx, payload) : undefined) };
  }
  return { ...domain, calls, views, internal, jobs } as unknown as OwnerDomain;
};

export const emailDomain = gateEmailDomain(runningEmailDomain);

export type { EmailCalls };
