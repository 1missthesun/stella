// A conversation's activity board (`@stella/contracts/backend/activity`): the orchestrator's board of
// topics in play (`activity.board`, from its `board` tool) and each task's step checklist
// (`activity.steps`, from a task's `steps` tool or Claude Code's own task tools). Devices watch
// `activity.get`. Shared by the account's cloud store, which also says what it knows of the linked
// tasks, and a computer's own store when no one is signed in, whose UI overlays its own tasks.
import {
  applyBoardOps,
  applyStepOps,
  BOARD_LIMITS,
  boardItemShownState,
  STEP_LIMITS,
  type ActivitySnapshot,
  type BoardItem,
  type BoardOpResult,
  type TaskStep,
} from "@stella/contracts/backend/activity";
import { array, json, number, object, optional, string } from "../args.js";
import { enforceOwnerRateLimit } from "../rate-limit.js";
import type { CoreDomain, OwnerCoreContext, OwnerCoreViewContext, OwnerDb, OwnerDbReader } from "../core.js";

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

/**
 * The highest board id each conversation's board ever gave out, kept with it: a topic that leaves
 * (dismissed, cleared, the board emptied) never has its id given to a new one, so an edit aimed at
 * the old topic can't land on the new.
 */
export const ACTIVITY_BOARD_IDS_MIGRATION = {
  id: "activity.2-board-id-high-water",
  statements: ["ALTER TABLE activity_boards ADD COLUMN id_high INTEGER NOT NULL DEFAULT 0"],
};

/** `activity.get` reads a chat's newest checklists in time order instead of every checklist the chat kept. */
export const ACTIVITY_STEPS_RECENT_MIGRATION = {
  id: "activity.3-steps-recent",
  statements: ["CREATE INDEX IF NOT EXISTS activity_steps_recent ON activity_steps (conversation_id, updated_at DESC)"],
};

const CONVERSATION_PATTERN = /^[\w.:-]{1,160}$/u;
const BOARD_RATE = { count: 120, windowMs: 60_000 };
const STEPS_RATE = { count: 600, windowMs: 60_000 };
/** Checklists of tasks this old are no longer shown or kept. */
const STEPS_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_STEP_ROWS = 60;

const conversationArg = string({ min: 1, max: 160, pattern: CONVERSATION_PATTERN });

export const parseJson = <T>(text: string | null | undefined, fallback: T): T => {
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

const readBoard = (db: OwnerDbReader, conversationId: string): { items: BoardItem[]; idHigh: number } => {
  const row = db.one<{ items_json: string; id_high: number | null }>(
    "SELECT items_json, id_high FROM activity_boards WHERE conversation_id = ?",
    conversationId,
  );
  return { items: parseJson<BoardItem[]>(row?.items_json, []), idHigh: row?.id_high ?? 0 };
};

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

/** What a store knows of the tasks a board names: their status, and the checklists of their helpers. */
export type ActivityTaskSource = {
  tasks(db: OwnerDbReader, conversationId: string, wanted: ReadonlySet<string>): ActivitySnapshot["tasks"];
  withHelperSteps(
    db: OwnerDbReader,
    conversationId: string,
    linked: readonly string[],
    steps: ActivitySnapshot["steps"],
  ): ActivitySnapshot["steps"];
};

const NO_TASKS: ActivityTaskSource = {
  tasks: () => ({}),
  withHelperSteps: (_db, _conversationId, _linked, steps) => steps,
};

export const readActivity = (
  db: OwnerDbReader,
  conversationId: string,
  now: number,
  source: ActivityTaskSource = NO_TASKS,
): ActivitySnapshot => {
  const items = readItems(db, conversationId);
  const steps = source.withHelperSteps(db, conversationId, items.flatMap((item) => item.tasks ?? []), readSteps(db, conversationId, now));
  const wanted = new Set<string>([...items.flatMap((item) => item.tasks ?? []), ...Object.keys(steps)]);
  return { items, steps, tasks: source.tasks(db, conversationId, wanted) };
};

/**
 * Applies board ops in the owner's own write. Clear done (`ifDone`) is decided here, on the linked
 * tasks as this store knows them now, not as the device last saw them: a topic whose task started
 * again (or was linked to a running one) stays. Tasks a store doesn't know (a signed-out computer's
 * own store knows none; devices overlay them) are taken as the device showed them, with the item's
 * revision and stored state still checked.
 */
export const applyBoard = (
  ctx: OwnerCoreContext,
  args: { conversationId: string; ops: unknown[]; defaultSeq?: number },
  source: ActivityTaskSource = NO_TASKS,
): { results: BoardOpResult[]; items: BoardItem[] } => {
  const board = readBoard(ctx.db, args.conversationId);
  const clears = args.ops.some((op) => Boolean(op) && typeof op === "object" && (op as { ifDone?: unknown }).ifDone === true);
  const tasks = clears && source !== NO_TASKS
    ? source.tasks(ctx.db, args.conversationId, new Set(board.items.flatMap((item) => item.tasks ?? [])))
    : null;
  const { items, results, idHighWater } = applyBoardOps(board.items, args.ops, ctx.now, args.defaultSeq, {
    idHighWater: board.idHigh,
    doneNow: (item) => {
      // A linked task this store knows is running keeps the topic. Tasks it doesn't know (another
      // computer's, overlaid by the devices) can't be read here: a working topic linked to them
      // goes by what the device saw, held to the revision it saw.
      const known = tasks ? (item.tasks ?? []).filter((id) => tasks[id] !== undefined) : [];
      if (tasks && known.length > 0 && boardItemShownState({ ...item, tasks: known }, tasks, ctx.now) === "working") return false;
      const shown = tasks ? boardItemShownState(item, tasks, ctx.now) : undefined;
      if (shown !== undefined) return shown === "done";
      return item.state === "done" || (item.state === "working" && (item.tasks?.length ?? 0) > 0);
    },
  });
  if (results.some((result) => result.ok)) {
    ctx.db.run(
      `INSERT INTO activity_boards (conversation_id, items_json, updated_at, id_high) VALUES (?, ?, ?, ?)
       ON CONFLICT (conversation_id) DO UPDATE SET items_json = excluded.items_json, updated_at = excluded.updated_at, id_high = excluded.id_high`,
      args.conversationId,
      JSON.stringify(items),
      ctx.now,
      idHighWater,
    );
  }
  return { results, items };
};

export const applySteps = (
  ctx: OwnerCoreContext,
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

const boardLimited = (ctx: OwnerCoreContext, args: BoardArgs, source: ActivityTaskSource = NO_TASKS) => {
  enforceOwnerRateLimit(ctx.db, ctx.now, "activity.board", BOARD_RATE, "The board was updated too often. Please wait a moment.");
  return applyBoard(ctx, args, source);
};

const stepsLimited = (ctx: OwnerCoreContext, args: StepsArgs) => {
  enforceOwnerRateLimit(ctx.db, ctx.now, "activity.steps", STEPS_RATE, "Steps were updated too often. Please wait a moment.");
  return applySteps(ctx, args);
};

/** Forgets a deleted conversation's board and checklists. */
export const deleteConversationActivity = (db: OwnerDb, conversationId: string): void => {
  db.run("DELETE FROM activity_boards WHERE conversation_id = ?", conversationId);
  db.run("DELETE FROM activity_steps WHERE conversation_id = ?", conversationId);
};

/** The activity domain, with what this store knows of the tasks the board names. */
export const createActivityDomain = <C extends OwnerCoreContext = OwnerCoreContext, V extends OwnerCoreViewContext = OwnerCoreViewContext>(
  source: ActivityTaskSource = NO_TASKS,
) =>
  ({
    name: "activity",
    migrations: [ACTIVITY_MIGRATION, ACTIVITY_BOARD_IDS_MIGRATION, ACTIVITY_STEPS_RECENT_MIGRATION],
    calls: {
      "activity.board": {
        scope: "owner",
        parse: boardArgs as never,
        handler: ((ctx: C, args: BoardArgs) => boardLimited(ctx, args, source)) as never,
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
        read: (ctx, args) => readActivity(ctx.db, args.conversationId, ctx.now, source),
      },
    },
    internal: {
      // The cloud orchestrator's `board` tool.
      "activity.board": (ctx: C, args: unknown) => boardLimited(ctx, boardArgs(args) as BoardArgs, source),
      // A cloud task's `steps` tool (turn broker).
      "activity.steps": (ctx: C, args: unknown) => stepsLimited(ctx, stepsArgs(args) as StepsArgs),
      // The cloud orchestrator's context.
      "activity.get": (ctx: C, args: unknown) =>
        readActivity(ctx.db, object({ conversationId: conversationArg })(args).conversationId, ctx.now, source),
    },
    purge: (ctx: C) => {
      ctx.db.run("DELETE FROM activity_boards");
      ctx.db.run("DELETE FROM activity_steps");
      return { pending: false };
    },
  }) satisfies CoreDomain<C, V>;
