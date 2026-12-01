// What the user cleared off the activity board.
//
// A board item leaves the board itself (`activity.board` drop), so every device and the orchestrator
// see it gone; until the board view says so it stays hidden here, matched by id and creation time
// (ids are reused once the newest item leaves). The drop names the item as it was shown (its creation
// time and stored state), so a stale press never takes a newer item under the same id, or one that
// moved on since; the board refuses those and the item shows again. A task row has no board entry, so this computer keeps
// the task ids it hid, per conversation, in uiState.
import { useSyncExternalStore } from "react";
import { BOARD_LIMITS, type BoardItem } from "@stella/contracts/backend/activity";
import { backendClient } from "@/platform/backend/backend-client";
import { uiState } from "@/platform/ui-state";
import { showToast } from "@/ui/toast";

const TASKS_KEY = "stella.activity.dismissedTasks";
const MAX_CONVERSATIONS = 16;
const MAX_TASKS = 200;

type HiddenTasks = Record<string, { ids: string[]; at: number }>;

const readHiddenTasks = (): HiddenTasks => {
  try {
    const parsed = JSON.parse(uiState.getItem(TASKS_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: HiddenTasks = {};
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      const e = entry as { ids?: unknown; at?: unknown };
      if (Array.isArray(e.ids) && e.ids.every((x) => typeof x === "string") && typeof e.at === "number") out[id] = { ids: e.ids as string[], at: e.at };
    }
    return out;
  } catch {
    return {};
  }
};

/** Board items on their way off the board: `${conversationId}\n${itemId}\n${createdAt}`. */
const leaving = new Set<string>();
const leavingKey = (conversationId: string, item: Pick<BoardItem, "id" | "createdAt">) => `${conversationId}\n${item.id}\n${item.createdAt}`;

let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Re-renders when anything is dismissed; read with the helpers below. */
export const useBoardDismissals = (): number => useSyncExternalStore(subscribe, () => version);

export const boardItemLeaving = (conversationId: string, item: Pick<BoardItem, "id" | "createdAt">): boolean => leaving.has(leavingKey(conversationId, item));

/** Task ids this computer hid in a conversation. */
export const hiddenTaskIds = (conversationId: string): ReadonlySet<string> => new Set(readHiddenTasks()[conversationId]?.ids ?? []);

const hideTasks = (conversationId: string, ids: readonly string[]) => {
  if (ids.length === 0) return;
  const map = readHiddenTasks();
  const merged = [...new Set([...(map[conversationId]?.ids ?? []), ...ids])].slice(-MAX_TASKS);
  map[conversationId] = { ids: merged, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > MAX_CONVERSATIONS)
    keys
      .sort((a, b) => map[b]!.at - map[a]!.at)
      .slice(MAX_CONVERSATIONS)
      .forEach((key) => delete map[key]);
  uiState.setItem(TASKS_KEY, JSON.stringify(map));
};

/**
 * Clears items and task rows off the board: items leave the board for good (with their linked
 * tasks' rows, which would otherwise take their place), task rows hide on this computer.
 */
export const dismissFromBoard = (
  conversationId: string,
  what: { items?: readonly Pick<BoardItem, "id" | "createdAt" | "state" | "tasks">[]; taskIds?: readonly string[] },
): void => {
  const items = what.items ?? [];
  hideTasks(conversationId, [...(what.taskIds ?? []), ...items.flatMap((item) => item.tasks ?? [])]);
  for (const item of items) leaving.add(leavingKey(conversationId, item));
  changed();
  for (let i = 0; i < items.length; i += BOARD_LIMITS.maxOpsPerCall) {
    const chunk = items.slice(i, i + BOARD_LIMITS.maxOpsPerCall);
    void backendClient
      .call("activity.board", { conversationId, ops: chunk.map((item) => ({ id: item.id, drop: true as const, ifCreatedAt: item.createdAt, ifState: item.state })) })
      .then(({ results }) => {
        // Ops report one by one, in order: an item the board kept shows again.
        let refused = false;
        let failed = false;
        chunk.forEach((item, i) => {
          const result = results[i];
          // Gone already (another device cleared it): what the user wanted.
          if (result?.ok || (result && result.missing)) return;
          leaving.delete(leavingKey(conversationId, item));
          refused = true;
          if (!result || !result.stale) failed = true;
        });
        if (refused) changed();
        if (failed) showToast("Couldn't clear that from the board. Try again in a moment.");
      })
      .catch(() => {
        for (const item of chunk) leaving.delete(leavingKey(conversationId, item));
        changed();
        showToast("Couldn't clear that from the board. Try again in a moment.");
      });
  }
};

/** Forgets items the board no longer holds, so a later item that reuses an id shows. */
export const settleLeaving = (conversationId: string, items: readonly Pick<BoardItem, "id" | "createdAt">[]): void => {
  const present = new Set(items.map((item) => leavingKey(conversationId, item)));
  let dropped = false;
  for (const key of leaving) {
    if (key.startsWith(`${conversationId}\n`) && !present.has(key)) {
      leaving.delete(key);
      dropped = true;
    }
  }
  if (dropped) changed();
};
