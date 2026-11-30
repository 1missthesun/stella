// A conversation's activity board (`@stella/contracts/backend/activity`): the orchestrator's board of
// topics in play (`activity.board`, from its `board` tool on a computer or in the cloud) and each
// task's step checklist (`activity.steps`, from a task's `steps` tool or Claude Code's own task
// tools). Devices watch `activity.get`, which also says what this account knows of the linked
// tasks, so a working topic shows as done the moment its tasks finish, with no model call.
import {
  applyBoardOps,
  applyStepOps,
  BOARD_LIMITS,
  STEP_LIMITS,
  type ActivitySnapshot,
  type BoardItem,
  type BoardOpResult,
  type BoardTaskStatus,
  type TaskStep,
} from "@stella/contracts/backend/activity";
import { placementRemoteThreadAgentId } from "@stella/contracts/placement-thread-id";
import { array, json, number, object, optional, string } from "../args.js";
import { enforceOwnerRateLimit } from "../rate-limit.js";
import type { OwnerContext, OwnerDb, OwnerDbReader, OwnerDomain } from "../registry.js";
import { endedWaiting, resultTextOf } from "./agent-reports.js";

export const ACTIVITY_MIGRATION = {
  id: "activity.1-init",
  statements: [
    `CREATE TABLE activity_boards (
       conversation_id TEXT PRIMARY KEY,
       items_json TEXT NOT NULL,
       updated_at INTEGER NOT NULL
     )`,
    `CREATE TABLE activity_steps (
       conversation_id TEXT NOT NULL,
       agent_id TEXT NOT NULL,
       steps_json TEXT NOT NULL,
       updated_at INTEGER NOT NULL,
       PRIMARY KEY (conversation_id, agent_id)
     )`,
  ],
};

const CONVERSATION_PATTERN = /^[\w.:-]{1,160}$/u;
const BOARD_RATE = { count: 120, windowMs: 60_000 };
const STEPS_RATE = { count: 600, windowMs: 60_000 };
/** Checklists of tasks this old are no longer shown or kept. */
const STEPS_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_STEP_ROWS = 60;

const conversationArg = string({ min: 1, max: 160, pattern: CONVERSATION_PATTERN });

const parseJson = <T>(text: string | null | undefined, fallback: T): T => {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

const readItems = (db: OwnerDbReader, conversationId: string): BoardItem[] =>
  parseJson<BoardItem[]>(
    db.one<{ items_json: string }>("SELECT items_json FROM activity_boards WHERE conversation_id = ?", conversationId)?.items_json,
    [],
  );

const readSteps = (db: OwnerDbReader, conversationId: string, now: number): ActivitySnapshot["steps"] => {
  const steps: ActivitySnapshot["steps"] = {};
  for (const row of db.all<{ agent_id: string; steps_json: string; updated_at: number }>(
    "SELECT agent_id, steps_json, updated_at FROM activity_steps WHERE conversation_id = ? AND updated_at > ? ORDER BY updated_at DESC LIMIT ?",
    conversationId,
    now - STEPS_KEEP_MS,
    MAX_STEP_ROWS,
  )) {
    steps[row.agent_id] = { steps: parseJson<TaskStep[]>(row.steps_json, []), updatedAt: row.updated_at };
  }
  return steps;
};

type ThreadRow = { thread_id: string; description: string; status: string; result_json: string | null; updated_at: number };

const taskStatus = (row: ThreadRow): BoardTaskStatus => {
  // A task whose turn ended waiting (on its helpers, a reply or a device) is still at work.
  const status: BoardTaskStatus["status"] = endedWaiting(row)
    ? "waiting"
    : row.status === "completed" || row.status === "failed" || row.status === "canceled"
      ? row.status
      : row.status === "running"
        ? "running"
        : "waiting";
  const result = status === "completed" ? resultTextOf(row.result_json).split(/\r?\n/u).find((line) => line.trim())?.trim().slice(0, BOARD_LIMITS.maxNoteChars + 1) : undefined;
  return {
    status,
    ...(row.description ? { title: row.description.slice(0, 80) } : {}),
    ...(result ? { result } : {}),
    ...(status === "completed" || status === "failed" || status === "canceled" ? { finishedAt: row.updated_at } : {}),
  };
};

/** What the account knows of the tasks the board and the checklists name, by thread id or its device alias. */
const readTasks = (db: OwnerDbReader, conversationId: string, wanted: ReadonlySet<string>): ActivitySnapshot["tasks"] => {
  const tasks: ActivitySnapshot["tasks"] = {};
  if (wanted.size === 0) return tasks;
  for (const row of db.all<ThreadRow>(
    "SELECT thread_id, description, status, result_json, updated_at FROM agent_threads WHERE conversation_id = ? ORDER BY updated_at DESC LIMIT 200",
    conversationId,
  )) {
    const direct = wanted.has(row.thread_id);
    const alias = direct ? undefined : placementRemoteThreadAgentId(row.thread_id);
    if (direct) tasks[row.thread_id] = taskStatus(row);
    else if (alias && wanted.has(alias)) tasks[alias] = taskStatus(row);
  }
  return tasks;
};

const HELPER_SEARCH_MAX = 24;

/**
 * A linked task with no checklist of its own that handed its work to helpers (a task placed on a
 * computer that started one there, say) shows its newest helper's checklist, so its topic still shows
 * the work moving.
 */
const withHelperSteps = (
  db: OwnerDbReader,
  conversationId: string,
  linked: readonly string[],
  steps: ActivitySnapshot["steps"],
): ActivitySnapshot["steps"] => {
  const out = { ...steps };
  for (const id of new Set(linked)) {
    if (out[id]?.steps.length) continue;
    const seen = new Set([id]);
    const queue = [id];
    let newest: ActivitySnapshot["steps"][string] | undefined;
    while (queue.length > 0 && seen.size < HELPER_SEARCH_MAX) {
      const parent = queue.shift()!;
      for (const row of db.all<{ thread_id: string }>(
        "SELECT thread_id FROM agent_threads WHERE conversation_id = ? AND parent_thread_id = ? ORDER BY updated_at DESC LIMIT 8",
        conversationId,
        parent,
      )) {
        if (seen.has(row.thread_id)) continue;
        seen.add(row.thread_id);
        queue.push(row.thread_id);
        const own = steps[row.thread_id];
        if (own?.steps.length && (!newest || own.updatedAt > newest.updatedAt)) newest = own;
      }
    }
    if (newest) out[id] = newest;
  }
  return out;
};

export const readActivity = (db: OwnerDbReader, conversationId: string, now: number): ActivitySnapshot => {
  const items = readItems(db, conversationId);
  const steps = withHelperSteps(db, conversationId, items.flatMap((item) => item.tasks ?? []), readSteps(db, conversationId, now));
  const wanted = new Set<string>([...items.flatMap((item) => item.tasks ?? []), ...Object.keys(steps)]);
  return { items, steps, tasks: readTasks(db, conversationId, wanted) };
};

export const applyBoard = (
  ctx: OwnerContext,
  args: { conversationId: string; ops: unknown[]; defaultSeq?: number },
): { results: BoardOpResult[]; items: BoardItem[] } => {
  const { items, results } = applyBoardOps(readItems(ctx.db, args.conversationId), args.ops, ctx.now, args.defaultSeq);
  if (results.some((result) => result.ok)) {
    ctx.db.run(
      `INSERT INTO activity_boards (conversation_id, items_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (conversation_id) DO UPDATE SET items_json = excluded.items_json, updated_at = excluded.updated_at`,
      args.conversationId,
      JSON.stringify(items),
      ctx.now,
    );
  }
  return { results, items };
};

export const applySteps = (
  ctx: OwnerContext,
  args: { conversationId: string; agentId: string; ops: unknown[] },
): { steps: TaskStep[] } => {
  const current = parseJson<TaskStep[]>(
    ctx.db.one<{ steps_json: string }>(
      "SELECT steps_json FROM activity_steps WHERE conversation_id = ? AND agent_id = ?",
      args.conversationId,
      args.agentId,
    )?.steps_json,
    [],
  );
  const steps = applyStepOps(current, args.ops);
  const text = JSON.stringify(steps);
  if (text !== JSON.stringify(current)) {
    ctx.db.run(
      `INSERT INTO activity_steps (conversation_id, agent_id, steps_json, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (conversation_id, agent_id) DO UPDATE SET steps_json = excluded.steps_json, updated_at = excluded.updated_at`,
      args.conversationId,
      args.agentId,
      text,
      ctx.now,
    );
    ctx.db.run("DELETE FROM activity_steps WHERE updated_at < ?", ctx.now - STEPS_KEEP_MS);
  }
  return { steps };
};

const boardArgs = object({
  conversationId: conversationArg,
  // Each op is checked by applyBoardOps, which reports on every op on its own.
  ops: array(json({ maxBytes: 4096 }), { max: BOARD_LIMITS.maxOpsPerCall }),
  defaultSeq: optional(number({ int: true, min: 0 })),
});

const stepsArgs = object({
  conversationId: conversationArg,
  agentId: string({ min: 1, max: 200 }),
  ops: array(json({ maxBytes: 8192 }), { max: STEP_LIMITS.maxOpsPerCall }),
});

type BoardArgs = { conversationId: string; ops: unknown[]; defaultSeq?: number };
type StepsArgs = { conversationId: string; agentId: string; ops: unknown[] };

const boardLimited = (ctx: OwnerContext, args: BoardArgs) => {
  enforceOwnerRateLimit(ctx.db, ctx.now, "activity.board", BOARD_RATE, "The board was updated too often. Please wait a moment.");
  return applyBoard(ctx, args);
};

const stepsLimited = (ctx: OwnerContext, args: StepsArgs) => {
  enforceOwnerRateLimit(ctx.db, ctx.now, "activity.steps", STEPS_RATE, "Steps were updated too often. Please wait a moment.");
  return applySteps(ctx, args);
};

/** Forgets a deleted conversation's board and checklists. */
export const deleteConversationActivity = (db: OwnerDb, conversationId: string): void => {
  db.run("DELETE FROM activity_boards WHERE conversation_id = ?", conversationId);
  db.run("DELETE FROM activity_steps WHERE conversation_id = ?", conversationId);
};

export const activityDomain = {
  name: "activity",
  migrations: [ACTIVITY_MIGRATION],
  calls: {
    "activity.board": {
      scope: "owner",
      parse: boardArgs as never,
      handler: boardLimited as never,
    },
    "activity.steps": {
      scope: "owner",
      parse: stepsArgs as never,
      handler: stepsLimited as never,
    },
  },
  views: {
    "activity.get": {
      parse: object({ conversationId: conversationArg }),
      read: (ctx, args) => readActivity(ctx.db, args.conversationId, ctx.now),
    },
  },
  internal: {
    // The cloud orchestrator's `board` tool.
    "activity.board": (ctx: OwnerContext, args: unknown) => boardLimited(ctx, boardArgs(args) as BoardArgs),
    // A cloud task's `steps` tool (turn broker).
    "activity.steps": (ctx: OwnerContext, args: unknown) => stepsLimited(ctx, stepsArgs(args) as StepsArgs),
    // The cloud orchestrator's context.
    "activity.get": (ctx: OwnerContext, args: unknown) =>
      readActivity(ctx.db, object({ conversationId: conversationArg })(args).conversationId, ctx.now),
  },
  purge: (ctx) => {
    ctx.db.run("DELETE FROM activity_boards");
    ctx.db.run("DELETE FROM activity_steps");
    return { pending: false };
  },
} satisfies OwnerDomain;
