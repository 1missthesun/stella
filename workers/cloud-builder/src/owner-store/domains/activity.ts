// The account's activity board (`@stella/owner-store/domains/activity`, shared with a computer's
// own store): in the cloud it also says what the account knows of the linked tasks, so a working
// topic shows as done the moment its tasks finish, with no model call.
import type { ActivitySnapshot, BoardTaskStatus } from "@stella/contracts/backend/activity";
import { BOARD_LIMITS } from "@stella/contracts/backend/activity";
import { createActivityDomain, readActivity as readStoredActivity, type ActivityTaskSource } from "@stella/owner-store/domains/activity";
import { placementRemoteThreadAgentId } from "@stella/contracts/placement-thread-id";
import type { OwnerContext, OwnerDbReader, OwnerDomain } from "../registry.js";
import { endedWaiting, resultTextOf } from "./agent-reports.js";

export {
  ACTIVITY_MIGRATION,
  applyBoard,
  applySteps,
  deleteConversationActivity,
} from "@stella/owner-store/domains/activity";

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
      // `+conversation_id` keeps SQLite on the parent index: on the conversation index (which also
      // matches the ORDER BY) a parent with fewer than 8 helpers reads every task the chat ever had,
      // on every live-view flush.
      for (const row of db.all<{ thread_id: string }>(
        "SELECT thread_id FROM agent_threads WHERE +conversation_id = ? AND parent_thread_id = ? ORDER BY updated_at DESC LIMIT 8",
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

const accountTasks: ActivityTaskSource = { tasks: readTasks, withHelperSteps };

export const readActivity = (db: OwnerDbReader, conversationId: string, now: number): ActivitySnapshot =>
  readStoredActivity(db, conversationId, now, accountTasks);

export const activityDomain = createActivityDomain<OwnerContext>(accountTasks) satisfies OwnerDomain;
