// What the user cleared off the activity board.
//
// A board item leaves the board itself (`activity.board` drop), so every device and the orchestrator
// see it gone; until the board view says so it stays hidden here, matched by id and creation time.
// The drop names the item as it was shown (its creation time, stored state and revision), so a stale
// press never takes an item that moved on since; Clear done also has the board check the item is done
// now (its tasks read again there), so a topic whose task started again stays. The board refuses
// those and the item shows again, with its tasks' rows. A task row has no board entry, so this
// computer keeps the task ids it hid, per conversation, in uiState.
import { useSyncExternalStore } from "react";
import { BOARD_LIMITS, type BoardItem } from "@stella/contracts/backend/activity";
import { backendClient } from "@/platform/backend/backend-client";
import { uiState } from "@/platform/ui-state";
import { showToast } from "@/kit/compat";

const TASKS_KEY = "stella.activity.dismissedTasks";
const MAX_CONVERSATIONS = 16;
const MAX_TASKS = 200;

type HiddenTasks = Record<string, { ids: string[]; at: number }>;

const EMPTY_HIDDEN_SET: ReadonlySet<string> = new Set();

let cachedHiddenRaw: string | null | undefined = undefined;
let cachedHiddenMap: HiddenTasks = {};
let cachedHiddenSets = new Map<string, ReadonlySet<string>>();

const parseHiddenTasks = (raw: string | null): HiddenTasks => {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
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

const getCachedHiddenTasks = (): HiddenTasks => {
  const raw = uiState.getItem(TASKS_KEY);
  if (raw !== cachedHiddenRaw) {
    cachedHiddenRaw = raw;
    cachedHiddenMap = parseHiddenTasks(raw);
    cachedHiddenSets = new Map();
  }
  return cachedHiddenMap;
};

const readHiddenTasks = (): HiddenTasks => {
  const cached = getCachedHiddenTasks();
  const copy: HiddenTasks = {};
  for (const [id, entry] of Object.entries(cached)) {
    copy[id] = { ids: entry.ids.slice(), at: entry.at };
  }
  return copy;
};

const writeHiddenTasks = (map: HiddenTasks): void => {
  const raw = JSON.stringify(map);
  uiState.setItem(TASKS_KEY, raw);
  cachedHiddenRaw = raw;
  cachedHiddenMap = map;
  cachedHiddenSets = new Map();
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
let externalSyncRegistered = false;
const ensureExternalSync = () => {
  if (externalSyncRegistered) return;
  externalSyncRegistered = true;
  uiState.onExternalChange((key, value) => {
    if (key !== TASKS_KEY) return;
    if (value === cachedHiddenRaw) return;
    cachedHiddenRaw = value;
    cachedHiddenMap = parseHiddenTasks(value);
    cachedHiddenSets = new Map();
    changed();
  });
};
const subscribe = (listener: () => void) => {
  ensureExternalSync();
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Re-renders when anything is dismissed; read with the helpers below. */
export const useBoardDismissals = (): number => useSyncExternalStore(subscribe, () => version);

export const boardItemLeaving = (conversationId: string, item: Pick<BoardItem, "id" | "createdAt">): boolean => leaving.has(leavingKey(conversationId, item));

/** Task ids this computer hid in a conversation. */
export const hiddenTaskIds = (conversationId: string): ReadonlySet<string> => {
  const map = getCachedHiddenTasks();
  const entry = map[conversationId];
  if (!entry || entry.ids.length === 0) return EMPTY_HIDDEN_SET;
  let set = cachedHiddenSets.get(conversationId);
  if (!set) {
    set = new Set(entry.ids);
    cachedHiddenSets.set(conversationId, set);
  }
  return set;
};

/** Hides task rows; returns the ids that weren't hidden before (what undoing this shows again). */
const hideTasks = (conversationId: string, ids: readonly string[]): string[] => {
  if (ids.length === 0) return [];
  const map = readHiddenTasks();
  const before = new Set(map[conversationId]?.ids ?? []);
  const added = [...new Set(ids)].filter((id) => !before.has(id));
  const merged = [...new Set([...(map[conversationId]?.ids ?? []), ...ids])].slice(-MAX_TASKS);
  map[conversationId] = { ids: merged, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > MAX_CONVERSATIONS)
    keys
      .sort((a, b) => map[b]!.at - map[a]!.at)
      .slice(MAX_CONVERSATIONS)
      .forEach((key) => delete map[key]);
  writeHiddenTasks(map);
  return added;
};

const unhideTasks = (conversationId: string, ids: readonly string[]) => {
  if (ids.length === 0) return;
  const map = readHiddenTasks();
  const entry = map[conversationId];
  if (!entry) return;
  const gone = new Set(ids);
  map[conversationId] = { ...entry, ids: entry.ids.filter((id) => !gone.has(id)) };
  writeHiddenTasks(map);
};

type ShownBoardItem = Pick<BoardItem, "id" | "createdAt" | "state" | "tasks" | "rev">;

/**
 * Clears items and task rows off the board: items leave the board for good (with their linked
 * tasks' rows, which would otherwise take their place), task rows hide on this computer.
 * `ifDone` (Clear done): each item goes only if the board finds it done now. An item the board
 * keeps shows again, and so do the task rows hidden with it.
 */
export const dismissFromBoard = (
  conversationId: string,
  what: { items?: readonly ShownBoardItem[]; taskIds?: readonly string[]; ifDone?: boolean },
): void => {
  const items = what.items ?? [];
  hideTasks(conversationId, what.taskIds ?? []);
  // Each item's tasks hide with it while its drop is asked for, and show again if it's refused.
  const hiddenWith = new Map(items.map((item) => [item, hideTasks(conversationId, item.tasks ?? [])]));
  for (const item of items) leaving.add(leavingKey(conversationId, item));
  changed();
  const keep = (item: ShownBoardItem) => {
    leaving.delete(leavingKey(conversationId, item));
    unhideTasks(conversationId, hiddenWith.get(item) ?? []);
  };
  for (let i = 0; i < items.length; i += BOARD_LIMITS.maxOpsPerCall) {
    const chunk = items.slice(i, i + BOARD_LIMITS.maxOpsPerCall);
    const ops = chunk.map((item) => ({
      id: item.id,
      drop: true as const,
      ifCreatedAt: item.createdAt,
      ifState: item.state,
      ifRev: item.rev ?? 0,
      ...(what.ifDone ? { ifDone: true as const } : {}),
    }));
    void backendClient
      .call("activity.board", { conversationId, ops })
      .then(({ results }) => {
        // Ops report one by one, in order: an item the board kept shows again.
        let refused = false;
        let failed = false;
        chunk.forEach((item, i) => {
          const result = results[i];
          // Gone already (another device cleared it): what the user wanted.
          if (result?.ok || (result && result.missing)) return;
          keep(item);
          refused = true;
          if (!result || !result.stale) failed = true;
        });
        if (refused) changed();
        if (failed) showToast("Couldn't clear that from the board. Try again in a moment.");
      })
      .catch(() => {
        for (const item of chunk) keep(item);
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
