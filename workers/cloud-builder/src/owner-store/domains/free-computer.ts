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
 *   ChatGPT/Claude/Gemini plan still work.
 * - `exempt`: a dev test account (`@test.stella.local` where test accounts are
 *   on): never claims a computer and is never held back, so test setups make
 *   any number of accounts on one computer, unless its email has
 *   `+freecomputer` (the opt-in that proves this rule).
 *
 * Paying accounts and self-hosted backends are never decided. Accounts that
 * already spent Free before this rule keep their allowance and claim the
 * computer they are on.
 */

export type FreeComputerState = "granted" | "withheld" | "exempt";
type ComputerKeyKind = "device" | "machine";

/** What billing says about the account, read by the caller from its billing row. */
export type FreeComputerStanding = {
  /** On the Free plan with nothing paying for it (no subscription, credit or unlimited use). */
  eligible: boolean;
  /** Has already spent part of its free allowance. */
  started: boolean;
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

const decide = (ctx: OwnerContext, state: FreeComputerState, via: string, source: string): FreeComputerState => {
  ctx.db.run(
    `INSERT INTO free_computer (id, state, via, decided_at) VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET state = excluded.state, via = excluded.via, decided_at = excluded.decided_at`,
    state,
    via,
    ctx.now,
  );
  log("info", "free_computer_decided", { ownerId: ctx.ownerId, state, via, source });
  return state;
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

const placeholders = (count: number) => Array.from({ length: count }, () => "?").join(", ");

/** The first of `keys` another account holds, machine keys first. */
const heldByOther = async (database: D1Database, ownerId: string, keys: ComputerKey[]): Promise<ComputerKey | null> => {
  const rows = await database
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
 * `final` is false where only the device key is known (device registration):
 * that can find the computer taken, but only a session mint, which also
 * carries the machine id, gives the allowance.
 */
export const settleFreeComputer = async (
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
  if (current === "withheld" || current === "exempt") return current;
  const database = ctx.env.DB;
  if (!database || ownerModeEnabled(ctx.env)) return current;
  const keys = unseen(ctx, await computerKeys(input));
  if (keys.length === 0) return current;

  if (current === "granted") {
    // The computer it was given on, seen by a key it didn't send before (an
    // updated desktop's machine id, a reinstall's device key), is claimed by
    // that key too. Another computer stays free for its own first account.
    const all = await computerKeys(input);
    const mine = await database
      .prepare(`SELECT 1 AS mine FROM free_computers WHERE key_hash IN (${placeholders(all.length)}) AND owner_id = ? LIMIT 1`)
      .bind(...all.map((key) => key.hash), ctx.ownerId)
      .first();
    if (mine) await claim(database, ctx.ownerId, keys, ctx.now);
    remember(ctx, keys);
    return current;
  }

  if (!input.standing.eligible) return null;
  if (await isExemptTestAccount(ctx.env, database, ctx.ownerId)) {
    return decide(ctx, "exempt", "test_account", input.source);
  }
  if (input.standing.started) {
    await claim(database, ctx.ownerId, keys, ctx.now);
    remember(ctx, keys);
    return decide(ctx, "granted", "started", input.source);
  }
  const taken = await heldByOther(database, ctx.ownerId, keys);
  if (taken) return decide(ctx, "withheld", taken.kind, input.source);
  if (!input.final) return null;
  await claim(database, ctx.ownerId, keys, ctx.now);
  // Two new accounts on one computer at once: the claim that landed first wins.
  const lost = await heldByOther(database, ctx.ownerId, keys);
  if (lost) {
    await database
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
export const grantFreeComputer = (ctx: OwnerContext, actor: string): FreeComputerState =>
  decide(ctx, "granted", `admin:${actor}`, "admin");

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
  migrations: [FREE_COMPUTER_MIGRATION],
  purge: purgeFreeComputer,
} satisfies OwnerDomain;