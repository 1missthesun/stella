// Built-in memory upkeep: after enough memory changed (wherever it was written: a computer's sync or the cloud),
// and no sooner than once a day, Stella tidies the account's memory in one quiet task on the user's own plan.
import { MEMORY_UPKEEP_DESCRIPTION } from "@stella/contracts/upkeep";
import type { MemoryFileInfo } from "@stella/node-shared/memory/memory-client.js";
import { runsOnOwnAccountPlan } from "@stella/contracts/agent-engine";
import type { Migration, OwnerContext } from "../registry.js";
import { readMainConversationId } from "./conversations.js";
import { resolveCurrentDeviceId } from "./devices.js";

export const MEMORY_UPKEEP_JOB = "home.memoryUpkeep";
const JOB_ID = "home.memoryUpkeep";
/** Activity is looked at this long after it starts, so a burst of writes is one look. */
const CHECK_DELAY_MS = 10 * 60_000;
/** Bytes of memory that changed since the last tidy before the next one: roughly 40 lines. */
export const MEMORY_UPKEEP_CHANGED_BYTES = 6_000;
export const MEMORY_UPKEEP_COOLDOWN_MS = 24 * 60 * 60_000;
/** The tidy's own rewrite isn't counted: the baseline is taken again once it has had time to finish. */
const REBASELINE_AFTER_MS = 2 * 60 * 60_000;

export const MEMORY_UPKEEP_MIGRATION: Migration = {
  id: "home.3-memory-upkeep",
  statements: [
    `CREATE TABLE memory_upkeep (
       id INTEGER PRIMARY KEY CHECK (id = 1),
       baseline_json TEXT,
       check_at INTEGER,
       ran_at INTEGER,
       rebaseline_at INTEGER
     )`,
  ],
};

export const MEMORY_UPKEEP_TABLES = ["memory_upkeep"] as const;

type UpkeepRow = {
  baseline_json: string | null;
  check_at: number | null;
  ran_at: number | null;
  rebaseline_at: number | null;
};

type Baseline = Record<string, { sha: string; size: number }>;

const readRow = (ctx: Pick<OwnerContext, "db">): UpkeepRow =>
  ctx.db.one<UpkeepRow>("SELECT baseline_json, check_at, ran_at, rebaseline_at FROM memory_upkeep WHERE id = 1") ?? {
    baseline_json: null,
    check_at: null,
    ran_at: null,
    rebaseline_at: null,
  };

const writeRow = (ctx: Pick<OwnerContext, "db">, row: UpkeepRow): void => {
  ctx.db.run(
    `INSERT INTO memory_upkeep (id, baseline_json, check_at, ran_at, rebaseline_at) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET baseline_json = excluded.baseline_json, check_at = excluded.check_at,
       ran_at = excluded.ran_at, rebaseline_at = excluded.rebaseline_at`,
    row.baseline_json,
    row.check_at,
    row.ran_at,
    row.rebaseline_at,
  );
};

const log = (event: string, data: Record<string, unknown>): void =>
  console.log(JSON.stringify({ event, ...data }));

/** Memory changed or work started: look at memory once, a little later. Nothing is looked at for an idle account. */
export const noteMemoryActivity = (ctx: Pick<OwnerContext, "db" | "jobs" | "now">): void => {
  const row = readRow(ctx);
  if (row.check_at !== null && row.check_at > ctx.now) return;
  const at = ctx.now + CHECK_DELAY_MS;
  writeRow(ctx, { ...row, check_at: at });
  ctx.jobs.schedule(MEMORY_UPKEEP_JOB, at, {}, { id: JOB_ID });
};

const baselineOf = (files: readonly MemoryFileInfo[]): Baseline =>
  Object.fromEntries(files.map((file) => [file.path, { sha: file.sha, size: file.size }]));

const parseBaseline = (json: string | null): Baseline | null => {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Baseline) : null;
  } catch {
    return null;
  }
};

/** How much memory changed: a changed file counts its growth or shrinkage (at least a line), a new or gone file all of it. */
export const memoryChangedBytes = (baseline: Baseline, files: readonly MemoryFileInfo[]): number => {
  let changed = 0;
  const seen = new Set<string>();
  for (const file of files) {
    seen.add(file.path);
    const before = baseline[file.path];
    if (!before) changed += file.size;
    else if (before.sha !== file.sha) changed += Math.max(Math.abs(file.size - before.size), 80);
  }
  for (const [path, before] of Object.entries(baseline)) if (!seen.has(path)) changed += before.size;
  return changed;
};

type Place = { kind: "device"; deviceId: string } | { kind: "cloud" };

/**
 * Where the tidy can run on the user's own plan: the computer Stella runs on when it is online and runs Stella on its
 * own Claude, ChatGPT or Gemini plan (capability `upkeep`), else the cloud when the account's model there is the
 * user's Claude or ChatGPT plan. Never a Stella model.
 */
const placeUpkeep = async (
  ctx: OwnerContext,
  snapshot: Awaited<ReturnType<OwnerContext["host"]["snapshot"]>>,
  conversationId: string,
): Promise<Place | { skipped: string }> => {
  const target = await ctx.host
    .agentReportTarget({ conversationId, ownerGeneration: snapshot.ownerGeneration })
    .catch(() => null);
  if (target?.kind === "device") {
    const deviceId = resolveCurrentDeviceId(ctx.db, target.deviceId);
    const device = (await ctx.host.deviceDestinations()).find((candidate) => candidate.deviceId === deviceId);
    if (device?.online && device.availability?.capabilities?.includes("upkeep")) return { kind: "device", deviceId };
  }
  if (runsOnOwnAccountPlan(snapshot.execution)) return { kind: "cloud" };
  return { skipped: target?.kind === "device" ? "stella_computer_not_on_own_plan" : "not_on_own_plan" };
};

export const runMemoryUpkeepCheck = async (
  ctx: OwnerContext,
  files: readonly MemoryFileInfo[] | null,
): Promise<void> => {
  const row = { ...readRow(ctx), check_at: null };
  const owner = ctx.ownerId.slice(0, 12);
  if (files === null) {
    writeRow(ctx, row);
    return;
  }
  const baseline = parseBaseline(row.baseline_json);
  if (!baseline || (row.rebaseline_at !== null && ctx.now >= row.rebaseline_at)) {
    writeRow(ctx, { ...row, baseline_json: JSON.stringify(baselineOf(files)), rebaseline_at: null });
    log("memory_upkeep_baseline", { owner, files: files.length });
    return;
  }
  const changed = memoryChangedBytes(baseline, files);
  const cooling = row.ran_at !== null && ctx.now - row.ran_at < MEMORY_UPKEEP_COOLDOWN_MS;
  if (changed < MEMORY_UPKEEP_CHANGED_BYTES || cooling || row.rebaseline_at !== null) {
    writeRow(ctx, row);
    log("memory_upkeep_checked", { owner, changed, cooling });
    return;
  }
  const snapshot = await ctx.host.snapshot();
  const conversationId = readMainConversationId(ctx.db);
  const place = snapshot.writable && conversationId ? await placeUpkeep(ctx, snapshot, conversationId) : { skipped: "no_chat" };
  if (!conversationId || "skipped" in place) {
    writeRow(ctx, row);
    log("memory_upkeep_skipped", { owner, changed, reason: "skipped" in place ? place.skipped : "no_chat" });
    return;
  }
  const rebaselineAt = ctx.now + REBASELINE_AFTER_MS;
  writeRow(ctx, { ...row, check_at: rebaselineAt, ran_at: ctx.now, rebaseline_at: rebaselineAt });
  ctx.jobs.schedule(MEMORY_UPKEEP_JOB, rebaselineAt, {}, { id: JOB_ID });
  try {
    await ctx.host.startScheduledTurn({
      ownerGeneration: snapshot.ownerGeneration,
      conversationId,
      clientMsgId: `upkeep-memory-${crypto.randomUUID()}`,
      prompt: memoryUpkeepBrief(changed),
      title: MEMORY_UPKEEP_DESCRIPTION,
      ...(place.kind === "device" ? { targetDeviceId: place.deviceId } : {}),
      agent: { description: MEMORY_UPKEEP_DESCRIPTION, ownPlan: true },
    });
    log("memory_upkeep_started", { owner, changed, place: place.kind });
  } catch (error) {
    log("memory_upkeep_start_failed", { owner, message: error instanceof Error ? error.message : String(error) });
  }
};

const memoryUpkeepBrief = (changed: number): string => `Routine upkeep of Stella's memory, started by Stella on her own because about ${Math.round(changed / 1000)} KB of it changed since it was last tidied. Nobody is waiting on it and the user isn't watching.

Stella's memory is the Markdown files in ~/.stella/memories: main.md (read on every turn, so it stays short), rules.md (the user's standing rules, which reach every task; at most 6,000 characters) and the area files in ~/.stella/memories/areas (one per area of the user's work or life). Tidy them:

1. First copy ~/.stella/memories to ~/.stella/backups/memory-upkeep/<YYYY-MM-DD-HHMM>/, and delete all but the newest 4 copies there.
2. Merge duplicate lines, and rewrite lines that contradict each other into one current line (the newer one wins when it is clear which is newer).
3. Compress long progress logs into a short record of what lasts. Before dropping something as finished or out of date, make sure it is; never drop a fact that may still be true. When unsure, keep it.
4. Move detail that crept into main.md or rules.md down to the area file it belongs in, and keep main.md's list of area files (if it has one) matching the files. Split an area file over about 32,000 characters by topic rather than cutting facts.
5. Keep each file's layout and the user's own wording of their rules and preferences. Touch nothing outside ~/.stella/memories except the backup. Re-read a file just before you write it and write it in one go, since Stella and other tasks write memory too.

Finish with send_message to "stella" and done: true, in one line: what you merged, moved or removed, or that nothing needed changing. It is routine upkeep: mention something that needs the user only if something does, such as a contradiction only they can settle.`;
