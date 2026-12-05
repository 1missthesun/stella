import { deviceKeyHash } from "@stella/contracts/gateway/dpop";
import { TEST_ACCOUNT_EMAIL_SUFFIX, testAccountsEnabled } from "../../auth/config.js";
import { log } from "../../build-session/shared/keys.js";
import { ownerModeEnabled } from "../../selfhost/owner-mode.js";
import type { OwnerContext, OwnerDbReader, OwnerDomain, OwnerPurgeMode } from "../registry.js";

/**
 * Free's one-time allowance belongs to the computer, not the account.
 *
 * Each computer gives the allowance once: to the first Free account that uses
 * Stella's models on it. A computer is known by its device key (kept across
 * sign-outs) and, from desktops that send it, a hash of its OS machine id
 * (kept across reinstalls). D1 `free_computers` holds which account each key
 * gave it to; the owner keeps its outcome here, so the cloud, phone and web
 * draw on the same answer (billing's lifetime window reads it):
 *
 * - `granted`: the account has its allowance (paid use, credit and other
 *   computers never change that).
 * - `withheld`: the computer's allowance went to another account, so this one
 *   starts with its free usage used; its own plan, credit or a connected
 *   ChatGPT/Claude/Gemini plan still work. Used later from a computer no
 *   account has claimed (its owner's own second computer), it is granted there.
 * - `exempt`: a dev test account (`@test.stella.local` where test accounts are
 *   on): never claims a computer and is never held back, so test setups make
 *   any number of accounts on one computer, unless its email has
 *   `+freecomputer` (the opt-in that proves this rule).
 *
 * Paying accounts and self-hosted backends are never decided. Accounts that
 * had already spent Free before this rule (`free_computer_legacy`, taken when
 * the rule first ran for the account) keep their allowance and claim the
 * computer they are on; spend after it never counts for that.
 *
 * One account settles one at a time (`serialFor`), and its first decision
 * stands (only support's override replaces it).
 */

export type FreeComputerState = "granted" | "withheld" | "exempt";
type ComputerKeyKind = "device" | "machine";

/** What billing says about the account, read by the caller from its billing row. */
export type FreeComputerStanding = {
  /** On the Free plan with nothing paying for it (no subscription, credit or unlimited use). */
  eligible: boolean;
};

export const FREE_COMPUTER_MIGRATION = {
  id: "free-computer.1-init",
  statements: [
    `CREATE TABLE free_computer (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       state TEXT NOT NULL,
       via TEXT NOT NULL,
       decided_at INTEGER NOT NULL
     )`,
    // Computer keys this account has already settled with D1, so a session mint
    // from a known computer needs no D1 round trip.
    `CREATE TABLE free_computer_keys (
       key_hash TEXT PRIMARY KEY,
       seen_at INTEGER NOT NULL
     )`,
  ],
};

/** Free spend from before this rule, taken once per account: it keeps that account's allowance. */
export const FREE_COMPUTER_LEGACY_MIGRATION = {
  id: "free-computer.2-legacy",
  statements: [
    `CREATE TABLE free_computer_legacy (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       used INTEGER NOT NULL
     )`,
    `INSERT INTO free_computer_legacy (id, used)
       SELECT 1, MAX(0, total_used - MAX(0, credit_consumed)) FROM billing_account WHERE id = 1`,
  ],
};

const TEST_OPT_IN = "+freecomputer";

type StateRow = { state: string; via: string; decided_at: number };

export const readFreeComputer = (
  db: OwnerDbReader,
): { state: FreeComputerState; via: string; decidedAt: number } | null => {
  const row = db.one<StateRow>("SELECT state, via, decided_at FROM free_computer WHERE id = 1");
  if (!row || (row.state !== "granted" && row.state !== "withheld" && row.state !== "exempt")) return null;
  return { state: row.state, via: row.via, decidedAt: row.decided_at };
};

/** Whether the computer's free allowance went to another account. */
export const freeAllowanceWithheld = (db: OwnerDbReader): boolean => readFreeComputer(db)?.state === "withheld";

const sha256Hex = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

type ComputerKey = { kind: ComputerKeyKind; hash: string };

const computerKeys = async (input: { deviceKeyHash?: string; machine?: string }): Promise<ComputerKey[]> => {
  const keys: ComputerKey[] = [];
  if (input.machine) keys.push({ kind: "machine", hash: `m:${await sha256Hex(`stella-free-computer:${input.machine}`)}` });
  if (input.deviceKeyHash) keys.push({ kind: "device", hash: `d:${input.deviceKeyHash}` });
  return keys;
};

/** Records the account's decision; the first one stands unless `replace` (support's override). */
const decide = (
  ctx: OwnerContext,
  state: FreeComputerState,
  via: string,
  source: string,
  replace = false,
): FreeComputerState => {
  ctx.db.run(
    `INSERT INTO free_computer (id, state, via, decided_at) VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO ${replace ? "UPDATE SET state = excluded.state, via = excluded.via, decided_at = excluded.decided_at" : "NOTHING"}`,
    state,
    via,
    ctx.now,
  );
  const decided = readFreeComputer(ctx.db)?.state ?? state;
  log("info", "free_computer_decided", { ownerId: ctx.ownerId, state: decided, via, source });
  return decided;
};

const legacySpend = (db: OwnerDbReader): number =>
  db.one<{ used: number }>("SELECT used FROM free_computer_legacy WHERE id = 1")?.used ?? 0;

// One account's settlements run one after another (its Durable Object runs in
// one isolate), so two mints, or a registration and a mint, can't both find it
// undecided and race each other's D1 claims. Only this account waits.
const settling = new Map<string, Promise<unknown>>();

const serialFor = <T>(ownerId: string, run: () => Promise<T>): Promise<T> => {
  const before = settling.get(ownerId) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(run);
  settling.set(ownerId, next);
  void next
    .catch(() => undefined)
    .finally(() => {
      if (settling.get(ownerId) === next) settling.delete(ownerId);
    });
  return next;
};

const remember = (ctx: OwnerContext, keys: ComputerKey[]): void => {
  for (const key of keys) {
    ctx.db.run(
      "INSERT INTO free_computer_keys (key_hash, seen_at) VALUES (?, ?) ON CONFLICT(key_hash) DO NOTHING",
      key.hash,
      ctx.now,
    );
  }
};

const unseen = (ctx: OwnerContext, keys: ComputerKey[]): ComputerKey[] =>
  keys.filter((key) => !ctx.db.one("SELECT 1 AS seen FROM free_computer_keys WHERE key_hash = ?", key.hash));

// sql-binds: at most two computer keys (a machine key and a device key)
const placeholders = (count: number) => Array.from({ length: count }, () => "?").join(", ");

/** The first of `keys` another account holds, machine keys first. */
const heldByOther = async (database: D1Database, ownerId: string, keys: ComputerKey[]): Promise<ComputerKey | null> => {
  const rows = await database
    // sql-binds: at most two computer keys (a machine key and a device key)
    .prepare(`SELECT key_hash FROM free_computers WHERE key_hash IN (${placeholders(keys.length)}) AND owner_id <> ?`)
    .bind(...keys.map((key) => key.hash), ownerId)
    .all<{ key_hash: string }>();
  const held = new Set((rows.results ?? []).map((row) => row.key_hash));
  return keys.find((key) => held.has(key.hash)) ?? null;
};

const claim = async (database: D1Database, ownerId: string, keys: ComputerKey[], now: number): Promise<void> => {
  await database.batch(
    keys.map((key) =>
      database
        .prepare("INSERT INTO free_computers (key_hash, owner_id, claimed_at) VALUES (?, ?, ?) ON CONFLICT(key_hash) DO NOTHING")
        .bind(key.hash, ownerId, now),
    ),
  );
};

const isExemptTestAccount = async (env: Cloudflare.Env, database: D1Database, ownerId: string): Promise<boolean> => {
  if (!testAccountsEnabled(env)) return false;
  const row = await database
    .prepare('SELECT "email" FROM "user" WHERE "id" = ?')
    .bind(ownerId)
    .first<{ email: string | null }>();
  const email = row?.email?.trim().toLowerCase() ?? "";
  return email.endsWith(TEST_ACCOUNT_EMAIL_SUFFIX) && !email.includes(TEST_OPT_IN);
};

/**
 * Settles this account's free allowance with the computer it is using.
 * `final` is false where only an unproven device key is known (device
 * registration): that can find the computer taken, and never claims or gives
 * anything; only a session mint, with its device proof and machine id, does.
 * Throws when D1 can't answer for an undecided account (the mint is then
 * retried), so an allowance is never handed out unsettled.
 */
export const settleFreeComputer = (
  ctx: OwnerContext,
  input: {
    deviceKeyHash?: string;
    machine?: string;
    standing: FreeComputerStanding;
    final: boolean;
    source: "session" | "register";
  },
): Promise<FreeComputerState | null> => serialFor(ctx.ownerId, () => settle(ctx, input));

const settle = async (
  ctx: OwnerContext,
  input: {
    deviceKeyHash?: string;
    machine?: string;
    standing: FreeComputerStanding;
    final: boolean;
    source: "session" | "register";
  },
): Promise<FreeComputerState | null> => {
  const current = readFreeComputer(ctx.db)?.state ?? null;
  if (current === "exempt") return current;
  const database = ctx.env.DB;
  if (!database || ownerModeEnabled(ctx.env)) return current;
  const all = await computerKeys(input);
  const keys = unseen(ctx, all);
  if (keys.length === 0) return current;

  if (current === "withheld") {
    // Held back on a taken computer, then using one no other account has
    // claimed (its owner's own second computer): that computer gives it its
    // allowance. Claims are never released, so keys found taken are remembered.
    if (!input.final || !input.standing.eligible) return current;
    try {
      if (await heldByOther(database, ctx.ownerId, all)) {
        remember(ctx, keys);
        return current;
      }
      await claim(database, ctx.ownerId, keys, ctx.now);
      if (await heldByOther(database, ctx.ownerId, all)) {
        await database
          // sql-binds: at most two computer keys (a machine key and a device key)
          .prepare(`DELETE FROM free_computers WHERE key_hash IN (${placeholders(keys.length)}) AND owner_id = ?`)
          .bind(...keys.map((key) => key.hash), ctx.ownerId)
          .run();
        return current;
      }
      remember(ctx, keys);
      return decide(ctx, "granted", `own-computer:${all.map((key) => key.kind).join("+")}`, input.source, true);
    } catch (error) {
      log("error", "free_computer_recheck_failed", {
        ownerId: ctx.ownerId,
        message: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
      });
      return current;
    }
  }

  if (current === "granted") {
    // The computer it was given on, seen by a key it hasn't claimed yet (an
    // updated desktop's machine id, a reinstall's device key), is claimed by
    // that key too, once a key the mint proves is already this account's.
    // Another computer stays free for its own first account.
    if (!input.final) return current;
    try {
      const mine = await database
        // sql-binds: at most two computer keys (a machine key and a device key)
        .prepare(`SELECT 1 AS mine FROM free_computers WHERE key_hash IN (${placeholders(all.length)}) AND owner_id = ? LIMIT 1`)
        .bind(...all.map((key) => key.hash), ctx.ownerId)
        .first();
      if (mine) {
        await claim(database, ctx.ownerId, keys, ctx.now);
        remember(ctx, keys);
      }
    } catch (error) {
      log("error", "free_computer_alias_failed", {
        ownerId: ctx.ownerId,
        message: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
      });
    }
    return current;
  }

  if (!input.standing.eligible) return null;
  if (await isExemptTestAccount(ctx.env, database, ctx.ownerId)) {
    return decide(ctx, "exempt", "test_account", input.source);
  }
  const started = legacySpend(ctx.db) > 0;
  if (!started) {
    const taken = await heldByOther(database, ctx.ownerId, all);
    if (taken) return decide(ctx, "withheld", taken.kind, input.source);
  }
  if (!input.final) return null;
  await claim(database, ctx.ownerId, keys, ctx.now);
  if (started) {
    remember(ctx, keys);
    return decide(ctx, "granted", "started", input.source);
  }
  // Two new accounts on one computer at once: the claim that landed first wins.
  const lost = await heldByOther(database, ctx.ownerId, all);
  if (lost) {
    await database
      // sql-binds: at most two computer keys (a machine key and a device key)
      .prepare(`DELETE FROM free_computers WHERE key_hash IN (${placeholders(keys.length)}) AND owner_id = ?`)
      .bind(...keys.map((key) => key.hash), ctx.ownerId)
      .run();
    return decide(ctx, "withheld", lost.kind, input.source);
  }
  remember(ctx, keys);
  return decide(ctx, "granted", keys.map((key) => key.kind).join("+"), input.source);
};

const ED25519_SPKI_PREFIX = "302a300506032b6570032100";

/**
 * The device key hash (as in a device proof) of a desktop's registered public
 * key, a base64 Ed25519 SubjectPublicKeyInfo; undefined for any other shape.
 */
export const deviceKeyHashOfRegisteredKey = async (devicePublicKey: string): Promise<string | undefined> => {
  let der: Uint8Array;
  try {
    der = Uint8Array.from(atob(devicePublicKey), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
  if (der.byteLength !== 44) return undefined;
  const prefix = Array.from(der.subarray(0, 12), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (prefix !== ED25519_SPKI_PREFIX) return undefined;
  return await deviceKeyHash(der.subarray(12));
};

/** Support's override: gives this account its own free allowance again. */
export const grantFreeComputer = (ctx: OwnerContext, actor: string): Promise<FreeComputerState> =>
  serialFor(ctx.ownerId, () => Promise.resolve(decide(ctx, "granted", `admin:${actor}`, "admin", true)));

/**
 * A deleted account's computers stay claimed, so deleting an account and
 * making a new one doesn't bring the allowance back; only the account id is
 * dropped from the claim.
 */
const purgeFreeComputer = async (ctx: OwnerContext, mode: OwnerPurgeMode): Promise<{ pending: boolean }> => {
  if (mode !== "delete") return { pending: false };
  await ctx.env.DB?.prepare("UPDATE free_computers SET owner_id = 'deleted' WHERE owner_id = ?").bind(ctx.ownerId).run();
  ctx.db.run("DELETE FROM free_computer_keys");
  return { pending: false };
};

export const freeComputerDomain = {
  name: "freeComputer",
  migrations: [FREE_COMPUTER_MIGRATION, FREE_COMPUTER_LEGACY_MIGRATION],
  purge: purgeFreeComputer,
} satisfies OwnerDomain;