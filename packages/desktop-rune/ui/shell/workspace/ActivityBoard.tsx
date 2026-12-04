import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BOARD_AGING,
  boardTaskFinished,
  currentStepText,
  mergeBoardTaskStatus,
  plainLine,
  presentBoard,
  settleFinishedSteps,
  stepOutcomeShown,
  type ActivitySnapshot,
  type BoardItem,
  type BoardTaskStatus,
  type PresentedBoard,
  type PresentedBoardItem,
  type TaskStep,
} from "@stella/contracts/backend/activity";
import type { MessageRecord } from "@stella/contracts/local-chat";
import { useBackendView } from "@/platform/backend/use-backend-view";
import { stableStringify } from "@stella/contracts/backend/client";
import { deriveRunningActivityIndicatorEntries, type TaskItem } from "@/features/chat/lib/event-transforms";
import type { ActivityIndicatorEntry } from "@stella/contracts/activity-indicator";
import { openConversationFocus } from "@/features/chat/services/conversation-focus-store";
import { Icon, Icons, type IconData } from "../../kit";
import { alpha, mixOklch, useTokens } from "../../theme";
import { stripLook, useActivityScale, useActivityText } from "./activity-rows";
import { boardItemLeaving, hiddenTaskIds, settleLeaving, useBoardDismissals } from "./board-dismissals";
import { ROW_GLYPHS, STATUS_GLYPHS } from "./status-glyphs";
import { usePanelOpening } from "../topbar/chrome";

const EMPTY_SNAPSHOT: ActivitySnapshot = { items: [], steps: {}, tasks: {} };
const EMPTY_STEPS_RECORD: Readonly<Record<string, readonly TaskStep[]>> = {};
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_WORKING_ENTRIES: readonly ActivityIndicatorEntry[] = [];
const EMPTY_TASKS: readonly TaskItem[] = [];
const EMPTY_MESSAGES: readonly MessageRecord[] = [];
const MAX_TIMEOUT_MS = 2_147_483_647;
const ROW_ENTER = { opacity: 0, dur: 0.28 } as const;
const ROW_EXIT = { opacity: 0, dur: 0.14 } as const;

export type BoardChecklistEntry = { id: string; steps: readonly TaskStep[] };
export type BoardFocusTarget = { kind: "message"; id: string } | { kind: "agent"; threadId: string };

const sameStringArray = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const sameTaskSteps = (a: readonly TaskStep[] | undefined, b: readonly TaskStep[] | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const sa = a[i]!;
    const sb = b[i]!;
    if (sa === sb) continue;
    if (sa.key !== sb.key || sa.subject !== sb.subject || sa.activeForm !== sb.activeForm || sa.status !== sb.status || sa.outcome !== sb.outcome) {
      return false;
    }
  }
  return true;
};

const samePresentedItem = (a: PresentedBoardItem, b: PresentedBoardItem): boolean =>
  a === b ||
  (a.id === b.id &&
    a.title === b.title &&
    a.state === b.state &&
    a.note === b.note &&
    a.seq === b.seq &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.workingSince === b.workingSince &&
    a.rev === b.rev &&
    a.shownState === b.shownState &&
    a.shownNote === b.shownNote &&
    a.waitingSinceMs === b.waitingSinceMs &&
    a.older === b.older &&
    sameStringArray(a.tasks, b.tasks));

const reconcilePresentedList = (
  prevList: readonly PresentedBoardItem[],
  prevById: ReadonlyMap<string, PresentedBoardItem>,
  nextList: PresentedBoardItem[],
): PresentedBoardItem[] => {
  let allSame = prevList.length === nextList.length;
  const out = new Array<PresentedBoardItem>(nextList.length);
  for (let i = 0; i < nextList.length; i += 1) {
    const incoming = nextList[i]!;
    const existing = prevById.get(incoming.id);
    const chosen = existing && samePresentedItem(existing, incoming) ? existing : incoming;
    out[i] = chosen;
    if (allSame && prevList[i] !== chosen) allSame = false;
  }
  return allSame ? (prevList as PresentedBoardItem[]) : out;
};

const sameStringSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
};

const sameWorkingEntries = (a: readonly ActivityIndicatorEntry[], b: readonly ActivityIndicatorEntry[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.id !== b[i]!.id || a[i]!.title !== b[i]!.title) return false;
  }
  return true;
};

/**
 * Sleeps until wall-clock `deadlineMs` (`Date.now() >= deadlineMs`), rearming if a long delay was
 * clamped to `MAX_TIMEOUT_MS` or if a backward clock jump woke the timer early, and revalidating
 * immediately on window focus or visibility resume.
 */
export const scheduleWallDeadline = (deadlineMs: number, onDue: () => void): (() => void) => {
  let disposed = false;
  let timerId: number | null = null;

  const clear = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const arm = () => {
    if (disposed) return;
    clear();
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      onDue();
      return;
    }
    const delayMs = Math.min(MAX_TIMEOUT_MS, remaining);
    timerId = window.setTimeout(() => {
      timerId = null;
      arm();
    }, delayMs);
  };

  const handleResume = () => {
    if (disposed || document.visibilityState === "hidden") return;
    arm();
  };

  window.addEventListener("focus", handleResume);
  document.addEventListener("visibilitychange", handleResume);
  arm();

  return () => {
    disposed = true;
    clear();
    window.removeEventListener("focus", handleResume);
    document.removeEventListener("visibilitychange", handleResume);
  };
};

/**
 * Earliest future timestamp at which `presentBoard` can change its output for these items due to
 * wall-clock aging alone (working-unbacked timeout, done visibility/archive, needs_you sink,
 * parked older/archive). All thresholds in `activity.ts` use `>` / `<=` comparisons, so inclusive
 * boundaries flip at `base + threshold + 1`. Returns `null` when no item has a future deadline.
 */
const nextBoardAgingDeadlineMs = (
  items: readonly BoardItem[],
  board: PresentedBoard,
  now: number,
): number | null => {
  if (items.length === 0) return null;
  let earliest = Number.POSITIVE_INFINITY;
  const consider = (at: number) => {
    if (at > now && at < earliest) earliest = at;
  };
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.state === "working") {
      consider((item.workingSince ?? item.updatedAt) + BOARD_AGING.workingUnbackedMs + 1);
    } else if (item.state === "parked") {
      consider(item.updatedAt + BOARD_AGING.parkedArchiveMs + 1);
    } else if (item.state === "done") {
      consider(item.updatedAt + BOARD_AGING.doneArchiveMs + 1);
    }
  }
  for (let i = 0; i < board.needsYou.length; i += 1) {
    consider(board.needsYou[i]!.updatedAt + BOARD_AGING.needsYouSinkMs + 1);
  }
  for (let i = 0; i < board.parked.length; i += 1) {
    consider(board.parked[i]!.updatedAt + BOARD_AGING.parkedOlderMs + 1);
  }
  for (let i = 0; i < board.done.length; i += 1) {
    consider(board.done[i]!.updatedAt + BOARD_AGING.doneVisibleMs + 1);
  }
  return Number.isFinite(earliest) ? earliest : null;
};

type CachedBoardEntry = {
  snapshot: ActivitySnapshot;
  tasks: readonly TaskItem[];
  conversationId: string | null | undefined;
  boardConversationId: string | null;
  dismissals: number;
  model: ActivityBoardModel;
  nextDeadlineMs: number | null;
  itemsById: Map<string, PresentedBoardItem>;
};

// Shared across all `useActivityBoard` callers (top bar pill, composer row, open popover) so a
// single React commit computes `presentBoard` once instead of 2–3x, and preserves object identity
// of unchanged items, checklists, and working entries across updates.
const boardCacheByConv = new Map<string, CachedBoardEntry>();
const MAX_BOARD_CACHE_CONVS = 6;

const computeActivityBoard = (
  snapshot: ActivitySnapshot,
  tasks: readonly TaskItem[],
  conversationId: string | null | undefined,
  boardConversationId: string | null,
  dismissals: number,
): { model: ActivityBoardModel; nextDeadlineMs: number | null } => {
  const now = Date.now();
  const cacheKey = conversationId ?? "__none__";
  const prev = boardCacheByConv.get(cacheKey);
  if (
    prev &&
    prev.snapshot === snapshot &&
    prev.tasks === tasks &&
    prev.conversationId === conversationId &&
    prev.boardConversationId === boardConversationId &&
    prev.dismissals === dismissals &&
    (prev.nextDeadlineMs === null || now < prev.nextDeadlineMs)
  ) {
    return { model: prev.model, nextDeadlineMs: prev.nextDeadlineMs };
  }

  const known: Record<string, BoardTaskStatus> = { ...snapshot.tasks };
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i]!;
    known[task.id] = mergeBoardTaskStatus(snapshot.tasks[task.id], boardTaskStatus(task));
  }
  const items = boardConversationId ? snapshot.items.filter((item) => !boardItemLeaving(boardConversationId, item)) : snapshot.items;
  const rawBoard = presentBoard(items, known, now, snapshot.steps);
  const prevBoard = prev?.model.board;
  const prevItemsById = prev?.itemsById ?? new Map<string, PresentedBoardItem>();

  const needsYou = prevBoard ? reconcilePresentedList(prevBoard.needsYou, prevItemsById, rawBoard.needsYou) : rawBoard.needsYou;
  const working = prevBoard ? reconcilePresentedList(prevBoard.working, prevItemsById, rawBoard.working) : rawBoard.working;
  const parked = prevBoard ? reconcilePresentedList(prevBoard.parked, prevItemsById, rawBoard.parked) : rawBoard.parked;
  const parkedOlder = prevBoard ? reconcilePresentedList(prevBoard.parkedOlder, prevItemsById, rawBoard.parkedOlder) : rawBoard.parkedOlder;
  const done = prevBoard ? reconcilePresentedList(prevBoard.done, prevItemsById, rawBoard.done) : rawBoard.done;
  const earlierDone = prevBoard ? reconcilePresentedList(prevBoard.earlierDone, prevItemsById, rawBoard.earlierDone) : rawBoard.earlierDone;
  const board: PresentedBoard =
    prevBoard &&
    needsYou === prevBoard.needsYou &&
    working === prevBoard.working &&
    parked === prevBoard.parked &&
    parkedOlder === prevBoard.parkedOlder &&
    done === prevBoard.done &&
    earlierDone === prevBoard.earlierDone
      ? prevBoard
      : { needsYou, working, parked, parkedOlder, done, earlierDone };

  const prevSteps = prev?.model.steps ?? EMPTY_STEPS_RECORD;
  let stepsChanged = false;
  const nextSteps: Record<string, readonly TaskStep[]> = {};
  let nextStepKeyCount = 0;
  // A finished task's checklist never spins on a step it left marked running.
  for (const [id, entry] of Object.entries(snapshot.steps)) {
    if (entry.steps.length === 0) continue;
    nextStepKeyCount += 1;
    const settled = boardTaskFinished(known[id]) ? settleFinishedSteps(entry.steps) : entry.steps;
    const prevForId = prevSteps[id];
    if (prevForId && sameTaskSteps(prevForId, settled)) {
      nextSteps[id] = prevForId;
    } else {
      nextSteps[id] = settled;
      stepsChanged = true;
    }
  }
  const steps: Readonly<Record<string, readonly TaskStep[]>> =
    !stepsChanged && nextStepKeyCount === Object.keys(prevSteps).length
      ? prevSteps
      : nextStepKeyCount === 0
        ? EMPTY_STEPS_RECORD
        : nextSteps;

  const rawLinkedTaskIds = new Set<string>();
  const addLinked = (list: readonly PresentedBoardItem[]) => {
    for (let i = 0; i < list.length; i += 1) {
      const ids = list[i]!.tasks;
      if (!ids) continue;
      for (let j = 0; j < ids.length; j += 1) rawLinkedTaskIds.add(ids[j]!);
    }
  };
  addLinked(board.needsYou);
  addLinked(board.working);
  addLinked(board.done);
  const linkedTaskIds: ReadonlySet<string> =
    prev && sameStringSet(prev.model.linkedTaskIds, rawLinkedTaskIds)
      ? prev.model.linkedTaskIds
      : rawLinkedTaskIds.size === 0
        ? EMPTY_STRING_SET
        : rawLinkedTaskIds;

  const itemCount = board.needsYou.length + board.working.length + board.done.length + board.parked.length + board.parkedOlder.length;
  const hidden = conversationId ? hiddenTaskIds(conversationId) : EMPTY_STRING_SET;
  const excludeIds = linkedTaskIds.size === 0 ? hidden : hidden.size === 0 ? linkedTaskIds : new Set([...linkedTaskIds, ...hidden]);
  const rawWorkingEntries: ActivityIndicatorEntry[] = [
    ...board.working.map((item) => ({ id: `board:${item.id}`, title: item.title })),
    ...deriveRunningActivityIndicatorEntries(tasks, excludeIds),
  ];
  const workingEntries: readonly ActivityIndicatorEntry[] =
    prev && sameWorkingEntries(prev.model.workingEntries, rawWorkingEntries)
      ? prev.model.workingEntries
      : rawWorkingEntries.length === 0
        ? EMPTY_WORKING_ENTRIES
        : rawWorkingEntries;

  const rawTaskLineItems = new Set<string>();
  const lineTasks = new Set<string>();
  // Newest first, so the topic most recently handed to a task carries its line.
  for (let i = 0; i < board.working.length; i += 1) {
    const item = board.working[i]!;
    const task = item.tasks?.[0];
    if (task === undefined || lineTasks.has(task)) continue;
    lineTasks.add(task);
    rawTaskLineItems.add(item.id);
  }
  const taskLineItems: ReadonlySet<string> =
    prev && sameStringSet(prev.model.taskLineItems, rawTaskLineItems)
      ? prev.model.taskLineItems
      : rawTaskLineItems.size === 0
        ? EMPTY_STRING_SET
        : rawTaskLineItems;

  const model: ActivityBoardModel =
    prev &&
    prev.model.board === board &&
    prev.model.steps === steps &&
    prev.model.linkedTaskIds === linkedTaskIds &&
    prev.model.itemCount === itemCount &&
    prev.model.workingEntries === workingEntries &&
    prev.model.taskLineItems === taskLineItems &&
    prev.model.conversationId === boardConversationId
      ? prev.model
      : { board, steps, linkedTaskIds, itemCount, workingEntries, taskLineItems, conversationId: boardConversationId };

  const itemsById = new Map<string, PresentedBoardItem>();
  for (const list of [board.needsYou, board.working, board.parked, board.parkedOlder, board.done, board.earlierDone]) {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i]!;
      itemsById.set(item.id, item);
    }
  }
  const nextDeadlineMs = nextBoardAgingDeadlineMs(items, board, now);

  boardCacheByConv.delete(cacheKey);
  boardCacheByConv.set(cacheKey, {
    snapshot,
    tasks,
    conversationId,
    boardConversationId,
    dismissals,
    model,
    nextDeadlineMs,
    itemsById,
  });
  while (boardCacheByConv.size > MAX_BOARD_CACHE_CONVS) {
    const oldest = boardCacheByConv.keys().next().value;
    if (typeof oldest !== "string") break;
    boardCacheByConv.delete(oldest);
  }

  return { model, nextDeadlineMs };
};

const boardTaskStatus = (task: TaskItem): BoardTaskStatus => ({
  status:
    task.status === "running"
      ? task.waitingFor
        ? "waiting"
        : "running"
      : task.status === "completed"
        ? "completed"
        : task.status === "error"
          ? "failed"
          : "canceled",
  ...(task.description.trim() ? { title: task.description.trim() } : {}),
  ...(task.outputPreview?.trim() ? { result: task.outputPreview.trim() } : {}),
  ...(task.completedAtMs !== undefined ? { finishedAt: task.completedAtMs } : {}),
});

export type ActivityBoardModel = {
  board: PresentedBoard;
  /** Step checklists per task id. */
  steps: Readonly<Record<string, readonly TaskStep[]>>;
  /** Tasks some shown item links to (their own rows would repeat the item). */
  linkedTaskIds: ReadonlySet<string>;
  /** Items the board shows. */
  itemCount: number;
  /**
   * What spins under Working, as the activity pill counts it: the working topics, then running
   * tasks no shown topic stands for (and the user didn't clear).
   */
  workingEntries: readonly ActivityIndicatorEntry[];
  /**
   * Working topics that show their task's live line. Several topics handed to one task share its
   * line; only the newest shows it, the rest their own notes.
   */
  taskLineItems: ReadonlySet<string>;
  /**
   * The conversation the shown board belongs to; `null` while it is still the previous
   * conversation's (kept on screen while the new one loads). Dismiss and Clear done act on this one
   * and only when it is set.
   */
  conversationId: string | null;
};

/**
 * The conversation's board (`activity.get`) as it shows now: what the account knows of its linked
 * tasks, overlaid with this device's own view of them, so a working topic turns done the moment its
 * task finishes here.
 */
export function useActivityBoard(conversationId: string | null | undefined, tasks: readonly TaskItem[]): ActivityBoardModel {
  const view = useBackendView("activity.get", conversationId ? { conversationId } : "skip", { keepPreviousValue: true });
  const snapshot = view.value ?? EMPTY_SNAPSHOT;
  const boardConversationId =
    conversationId && view.value !== undefined && (view.valueFor === undefined || view.valueFor === stableStringify({ conversationId })) ? conversationId : null;
  const dismissals = useBoardDismissals();
  const [, setAgingVersion] = useState(0);
  // Once the board itself no longer holds a cleared item, it needs no hiding here.
  useEffect(() => {
    if (boardConversationId && view.status === "ready") settleLeaving(boardConversationId, snapshot.items);
  }, [boardConversationId, snapshot.items, view.status]);
  const { model, nextDeadlineMs } = computeActivityBoard(snapshot, tasks, conversationId, boardConversationId, dismissals);
  // Schedule a wall-deadline timer only when an item actually has a future aging transition (0 timers while idle).
  useEffect(() => {
    if (nextDeadlineMs === null) return;
    return scheduleWallDeadline(nextDeadlineMs, () => setAgingVersion((n) => n + 1));
  }, [nextDeadlineMs]);
  return model;
}

/** The loaded message the item came up in, for opening it in focus. */
const messageForSeq = (messages: readonly MessageRecord[], seq: number | undefined): MessageRecord | undefined =>
  seq === undefined ? undefined : messages.find((message) => message.sequence === seq);

/** A grouped topic opens its originating message, not an arbitrary member task. */
export const focusTargetFor = (
  item: PresentedBoardItem,
  messages: readonly MessageRecord[],
): { kind: "message"; id: string } | { kind: "agent"; threadId: string } | undefined => {
  const tasks = item.tasks ?? [];
  if (tasks.length === 1) return { kind: "agent", threadId: tasks[0]! };
  const message = messageForSeq(messages, item.seq);
  if (message) return { kind: "message", id: message._id };
  return tasks[0] ? { kind: "agent", threadId: tasks[0] } : undefined;
};

export const BoardSectionHead = memo(function BoardSectionHead({ label, first, action }: { label: string; first?: boolean; action?: { label: string; onPress: () => void } }) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  return (
    <row minH={Math.round(s.label * 1.45)} mt={first ? 0 : s.sectionMt} mb={s.sectionMb} pl={2} align="center" gap={8}>
      <text {...text.label} color={mixOklch(t.c.foreground, 44, "transparent")} grow={1} minW={0} nowrap truncate>
        {label}
      </text>
      {action ? (
        <box role="button" focusable label={action.label} px={6} py={1} mr={-6} my={-2} radius={s.radius - 3} hoverFill={s.hoverControls ? l.hover : undefined} motion={{ dur: 0.12 }} hoverGroup={s.hoverControls} shrink={false} onPress={action.onPress}>
          <text {...text.label} color={t.c.textWeak} hoverColor={s.hoverControls ? t.c.textStrong : undefined} nowrap>
            {action.label}
          </text>
        </box>
      ) : null}
    </row>
  );
});

const STEP_ICON: Record<TaskStep["status"], IconData> = {
  done: STATUS_GLYPHS.done,
  in_progress: STATUS_GLYPHS.working,
  pending: STATUS_GLYPHS.pending,
  skipped: STATUS_GLYPHS.skipped,
};

const REVEAL_S = 0.24;

/**
 * Content that slides open and shut under its row: its height rides `layout` from 0 to its own,
 * and it stays mounted once opened so closing animates too.
 */
export const Reveal = memo(function Reveal({ open, children }: { open: boolean; children?: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  // Only animate height/opacity after the open state actually changes post-mount: a row that
  // mounts already open inside an opening panel must not spawn a per-row isolated opacity layer.
  const initialOpen = useRef(open);
  const [toggled, setToggled] = useState(false);
  useEffect(() => {
    if (open !== initialOpen.current) setToggled(true);
    if (open) setMounted(true);
  }, [open]);
  const animate = toggled || open !== initialOpen.current;
  return (
    <col w="full" minW={0} h={open ? undefined : 0} clip={animate || !open ? 0 : undefined} layout={animate ? REVEAL_S : undefined} inert={!open}>
      {mounted || open ? (
        <col
          w="full"
          minW={0}
          opacity={animate ? (open ? 1 : 0) : undefined}
          motion={animate ? { dur: open ? REVEAL_S : REVEAL_S * 0.6 } : undefined}
          enter={animate ? { opacity: 0, dur: REVEAL_S } : undefined}
        >
          {children}
        </col>
      ) : null}
    </col>
  );
});

/** A task's step checklist: what's done, what runs now, what's left. An outcome shows only when it adds to its step. */
export const StepChecklist = memo(function StepChecklist({ steps }: { steps: readonly TaskStep[] }) {
  const t = useTokens();
  const s = useActivityScale();
  const text = useActivityText();
  const opening = usePanelOpening();
  const rowText = text.step;
  return (
    <col role="list" label="Steps" gap={s.stepGap} minW={0}>
      {steps.map((step) => {
        const running = step.status === "in_progress";
        const quiet = step.status === "pending" || step.status === "skipped";
        const outcome = step.status === "done" ? stepOutcomeShown(step) : undefined;
        return (
          <row key={step.key} gap={s.stepGapX} align="start" minW={0}>
            <box w={s.stepIconBox} h={Math.round(s.step * 1.35)} center shrink={false} inert>
              <Icon
                icon={STEP_ICON[step.status]}
                size={running ? s.stepIcon + 1 : step.status === "done" ? s.stepIcon + 0.5 : s.stepIcon}
                color={running ? t.c.interactive : quiet ? alpha(t.c.textWeak, 0.38) : step.status === "done" ? alpha(t.c.textWeak, 0.78) : t.c.textWeak}
                spin={running && !opening ? 1.4 : undefined}
              />
            </box>
            <col grow={1} minW={0} gap={1}>
              <text {...rowText} weight={running ? 500 : 400} color={running ? t.c.textStrong : quiet ? t.c.textWeak : t.c.textBase} maxLines={2} truncate>
                {plainLine(running && step.activeForm ? step.activeForm : step.subject)}
              </text>
              {outcome ? (
                <text {...text.meta} color={t.c.textWeak} maxLines={2} truncate>
                  {outcome}
                </text>
              ) : null}
            </col>
          </row>
        );
      })}
    </col>
  );
});

/** Whether a line already shows in these checklists (a step, its running form or its outcome). */
const inChecklists = (line: string, lists: readonly { steps: readonly TaskStep[] }[]): boolean =>
  lists.some((list) => list.steps.some((step) => [step.subject, step.activeForm, step.outcome].some((text) => text !== undefined && plainLine(text) === line)));

/** What a row's open control says for where it opens. */
export const openLabelFor = (target: { kind: "message" } | { kind: "agent" } | undefined): string => (target?.kind === "message" ? "Open message" : "Open task");

/**
 * One topic on the board: its title and one line (the step it's on, its outcome or its open
 * question). A topic with a checklist unfolds it in place when pressed, with Open under the
 * checklist for its task in focus; one without opens in focus (the overlay over the chat, never a
 * scroll). Under the pointer a row the user can clear (a question or a parked topic) also shows ×.
 */
export const BoardItemRow = memo(function BoardItemRow({
  item,
  conversationId,
  messages = EMPTY_MESSAGES,
  steps = EMPTY_STEPS_RECORD,
  tasks = EMPTY_TASKS,
  primaryTask,
  resolvedChecklists,
  resolvedTarget,
  expanded,
  onToggle,
  onDismiss,
  dot = false,
  taskLine = true,
  animateEnter = true,
  onNavigate,
}: {
  item: PresentedBoardItem;
  conversationId: string;
  messages?: readonly MessageRecord[];
  steps?: Readonly<Record<string, readonly TaskStep[]>>;
  tasks?: readonly TaskItem[];
  /** Narrow per-item props: passing these avoids re-rendering unrelated rows when other tasks/messages change. */
  primaryTask?: TaskItem;
  resolvedChecklists?: readonly BoardChecklistEntry[];
  resolvedTarget?: BoardFocusTarget | null;
  expanded: boolean;
  onToggle: (id: string, next: boolean) => void;
  onDismiss?: (item: PresentedBoardItem) => void;
  dot?: boolean;
  /** Whether a working row shows its task's live line (another topic on the same task may carry it). */
  taskLine?: boolean;
  /** Skip per-row opacity fade on initial panel mount (the panel morph already reveals its rows). */
  animateEnter?: boolean;
  onNavigate?: () => void;
}) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  const opening = usePanelOpening();
  const rowText = text.row;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const linked = item.tasks ?? [];
  const working = item.shownState === "working";
  const finished = item.shownState === "done";
  const checklists = useMemo(() => {
    if (resolvedChecklists !== undefined) return resolvedChecklists;
    return linked
      // A topic that's done doesn't show the checklist of a task that reported on it and went on to other work.
      .filter((id) => !finished || tasks.find((entry) => entry.id === id)?.status !== "running")
      .map((id) => ({ id, steps: steps[id] }))
      .filter((entry): entry is { id: string; steps: readonly TaskStep[] } => Boolean(entry.steps?.length))
      // A topic that's done never spins on a step its task left marked running.
      .map((entry) => (finished ? { ...entry, steps: settleFinishedSteps(entry.steps) } : entry));
  }, [finished, linked, resolvedChecklists, steps, tasks]);
  const expandable = checklists.length > 0;
  const task = primaryTask !== undefined ? primaryTask : linked.length > 0 ? tasks.find((entry) => entry.id === linked[0]) : undefined;
  // A task's status that only names the task (or the topic) says nothing under the topic's title.
  const status = task?.statusText ? plainLine(task.statusText) : "";
  const liveStatus = status && status !== plainLine(task?.description ?? "") && status !== item.title ? status : undefined;
  const line = working && taskLine
    ? // With a checklist, the step it's on; between steps, nothing (the checklist is the plan).
      expandable
      ? currentStepText(checklists[0]?.steps)
      : (liveStatus ?? item.shownNote)
    : item.shownNote;
  // Open, the checklist says what the line said.
  const lineShown = Boolean(line) && !(expanded && line && inChecklists(line, checklists));
  const target = resolvedTarget !== undefined ? (resolvedTarget ?? undefined) : focusTargetFor(item, messages);
  const openFocus = useMemo(
    () =>
      target
        ? () => {
            openConversationFocus({ conversationId, root: target, title: item.title });
            onNavigate?.();
          }
        : undefined,
    [conversationId, item.title, onNavigate, target],
  );
  const toggle = useCallback(() => onToggle(item.id, !expanded), [expanded, item.id, onToggle]);
  const handleDismiss = useMemo(() => (onDismiss ? () => onDismiss(item) : undefined), [item, onDismiss]);
  // A row with a checklist unfolds in place; one without opens where it came from.
  const primary = expandable ? toggle : openFocus;
  // Lit by the pointer (desktop only), or by focus only when it's visible (the keyboard's): the menu
  // focuses its first row when it opens, which must not look picked. On touch screens (`!s.hoverControls`),
  // skipping `onHover` avoids firing React state commits on every row crossed while scrolling.
  const lit = (s.hoverControls && hovered) || focused;
  const keyboardFocus = useCallback((on: boolean, visible: boolean) => setFocused(on && visible), []);
  const active = working || dot;
  const icon: ReactNode = working ? (
    <Icon icon={STATUS_GLYPHS.working} size={s.icon} color={t.c.textStrong} spin={opening ? undefined : 1.4} />
  ) : finished ? (
    <Icon icon={STATUS_GLYPHS.done} size={s.icon} color={alpha(t.c.textWeak, 0.8)} />
  ) : dot ? (
    <box w={s.dot} h={s.dot} radius={s.dot / 2} fill={t.c.interactive} />
  ) : (
    <Icon icon={STATUS_GLYPHS.parked} size={s.icon} color={alpha(t.c.textWeak, 0.55)} />
  );
  const lineH = Math.round(s.title * 1.35);
  const openLabel = openLabelFor(target);
  const controls = useRowControls({
    title: item.title,
    lit,
    expandable,
    expanded,
    onToggle: toggle,
    onDismiss: handleDismiss,
    onFocus: keyboardFocus,
    top: Math.max(2, Math.round(s.rowPy + lineH / 2 - s.chevron / 2)),
  });
  return (
    <col minW={0} enter={animateEnter ? ROW_ENTER : undefined} exit={ROW_EXIT}>
      <row align="start" minW={0} radius={s.radius} mx={-s.rowPx} fill={lit ? l.hover : undefined} motion={{ dur: 0.12 }} onHover={s.hoverControls ? setHovered : undefined}>
        <row
          role={primary ? "button" : undefined}
          focusable={Boolean(primary)}
          label={item.title}
          expanded={expandable ? expanded : undefined}
          align="start"
          gap={s.rowGap}
          grow={1}
          minW={0}
          py={s.rowPy}
          pl={s.rowPx}
          pr={controls.room}
          radius={s.radius}
          focusRing={{ width: 0, color: "transparent" }}
          onFocus={keyboardFocus}
          onPress={primary}
        >
          <box w={s.iconBox} h={lineH} center shrink={false} inert>
            {icon}
          </box>
          <col grow={1} minW={0}>
            <text {...rowText} weight={active ? 500 : 400} color={lit || active ? t.c.textStrong : t.c.textBase} nowrap truncate minW={0}>
              {item.title}
            </text>
            {expandable ? (
              <Reveal open={lineShown}>
                <text {...text.meta} color={t.c.textWeak} pt={2} nowrap truncate minW={0}>
                  {line}
                </text>
              </Reveal>
            ) : lineShown ? (
              <text {...text.meta} color={t.c.textWeak} pt={2} nowrap truncate minW={0}>
                {line}
              </text>
            ) : null}
          </col>
        </row>
        {controls.node}
      </row>
      {expandable ? (
        <Reveal open={expanded}>
          <col gap={8} pt={2} pb={s.rowPy} pl={s.iconBox + s.rowGap} minW={0}>
            {checklists.map((entry) => (
              <StepChecklist key={entry.id} steps={entry.steps} />
            ))}
            {openFocus ? <OpenAction label={openLabel} onPress={openFocus} /> : null}
          </col>
        </Reveal>
      ) : null}
    </col>
  );
});

/** The Open line under an unfolded row: where its work and report are, in focus. */
export const OpenAction = memo(function OpenAction({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  return (
    <row role="button" focusable label={label} align="center" gap={5} selfAlign="start" py={3} pl={5} pr={8} ml={-5} radius={s.radius - 2} hoverFill={s.hoverControls ? l.hover : undefined} motion={{ dur: 0.12 }} hoverGroup={s.hoverControls} onPress={onPress}>
      <Icon icon={ROW_GLYPHS.open} size={s.chevronIcon} color={t.c.textWeak} hoverColor={s.hoverControls ? t.c.textStrong : undefined} />
      <text {...text.meta} weight={500} color={t.c.textWeak} hoverColor={s.hoverControls ? t.c.textStrong : undefined} nowrap>
        {label}
      </text>
    </row>
  );
});

const CHEVRON_UP: IconData = {
  name: "stella/ChevronUp",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6.5 14.75 5.5-5.5 5.5 5.5"/></g>`,
};

/** One of a row's square controls at its end. */
const RowControl = memo(function RowControl({
  label,
  icon,
  iconSize,
  opacity,
  expanded,
  rotate,
  onPress,
  onFocus,
}: {
  label: string;
  icon: IconData;
  iconSize: number;
  opacity: number;
  expanded?: boolean;
  rotate?: number;
  onPress: () => void;
  onFocus?: (focused: boolean, visible: boolean) => void;
}) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  // A non-zero `<box rotate>` allocates an isolated offscreen layer every frame; when a chevron
  // starts expanded (e.g. Working with 1–3 tasks), draw the unrotated upward glyph until toggled.
  const initialRotate = useRef(rotate);
  const [rotated, setRotated] = useState(false);
  useEffect(() => {
    if (rotate !== initialRotate.current) setRotated(true);
  }, [rotate]);
  const useRotationBox = rotate !== undefined && (rotated || rotate !== initialRotate.current || (rotate !== 0 && icon !== Icons.stella.ChevronDown));
  const shownIcon = !useRotationBox && rotate !== undefined && rotate !== 0 && icon === Icons.stella.ChevronDown ? CHEVRON_UP : icon;
  // Fold partial opacity into the icon tint instead of putting `opacity < 1` on the `<box>`,
  // which would allocate an isolated offscreen render pass per button on every visible row.
  const hidden = opacity <= 0;
  const tint = hidden ? t.c.textWeak : opacity < 1 ? alpha(t.c.textWeak, opacity) : t.c.textWeak;
  const hoverTint = hidden ? t.c.textStrong : opacity < 1 ? alpha(t.c.textStrong, opacity) : t.c.textStrong;
  const glyph = <Icon icon={shownIcon} size={iconSize} strokeWidth={1.5} color={tint} hoverColor={s.hoverControls ? hoverTint : undefined} />;
  return (
    <box
      role="button"
      focusable
      label={label}
      expanded={expanded}
      w={s.chevron}
      h={s.chevron}
      shrink={false}
      radius={s.radius - 1}
      center
      opacity={hidden ? 0 : undefined}
      hoverFill={s.hoverControls ? l.hover : undefined}
      hoverGroup={s.hoverControls}
      motion={s.hoverControls ? { dur: 0.12 } : undefined}
      onFocus={onFocus}
      onPress={onPress}
    >
      {!useRotationBox ? glyph : <box rotate={rotate} motion={{ dur: REVEAL_S }}>{glyph}</box>}
    </box>
  );
});

/**
 * A row's controls at its end, centred on its title's line, each in a slot of its own that the row
 * always keeps: × (to clear it off the board) fades in under the pointer (always shown on a touch
 * screen) and the unfold chevron always shows. Nothing moves on hover: `room` is the padding the
 * row keeps for the slots, so its title truncates at the same place either way, and the slots sit
 * inside the row's highlight.
 */
export function useRowControls({
  title,
  lit,
  expandable,
  expanded,
  onToggle,
  onDismiss,
  onFocus,
  top,
}: {
  title: string;
  lit: boolean;
  expandable: boolean;
  expanded: boolean;
  onToggle: () => void;
  onDismiss?: () => void;
  onFocus?: (focused: boolean, visible: boolean) => void;
  top: number;
}): { node: ReactNode; room: number } {
  const s = useActivityScale();
  const slots = (onDismiss ? 1 : 0) + (expandable ? 1 : 0);
  if (slots === 0) return { node: null, room: s.rowPx + 2 };
  const dismissOpacity = lit ? 0.95 : s.hoverControls ? 0 : 0.45;
  return {
    room: slots * s.chevron + 8,
    node: (
      <row absolute={{ right: 4, top }} align="center">
        {onDismiss ? (
          <RowControl label={`Dismiss ${title}`} icon={ROW_GLYPHS.dismiss} iconSize={s.chevronIcon + 1} opacity={dismissOpacity} onPress={onDismiss} onFocus={onFocus} />
        ) : null}
        {expandable ? (
          <RowControl
            label={`${title} — ${expanded ? "collapse" : "expand"}`}
            icon={Icons.stella.ChevronDown}
            iconSize={s.chevronIcon}
            opacity={lit || expanded ? 0.95 : 0.45}
            expanded={expanded}
            rotate={expanded ? Math.PI : 0}
            onPress={onToggle}
            onFocus={onFocus}
          />
        ) : null}
      </row>
    ),
  };
}

/** A fold that counts what it holds ("Older · 3"), sliding open in place. */
export const BoardFold = memo(function BoardFold({ label, open, onToggle, children }: { label: string; open: boolean; onToggle: () => void; children?: ReactNode }) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  return (
    <col minW={0}>
      <row role="button" focusable label={label} expanded={open} align="center" gap={4} py={s.rowPy - 1} px={s.rowPx} mx={-s.rowPx} radius={s.radius} hoverFill={l.hover} motion={{ dur: 0.12 }} onPress={onToggle} hoverGroup selfAlign="start">
        <text {...text.label} color={t.c.textWeak} hoverColor={t.c.textStrong} nowrap>
          {label}
        </text>
        <box rotate={open ? Math.PI : 0} motion={{ dur: REVEAL_S }}>
          <Icon icon={Icons.stella.ChevronDown} size={s.label} strokeWidth={1.5} color={t.c.textWeak} />
        </box>
      </row>
      <Reveal open={open}>
        <col gap={2} minW={0}>
          {children}
        </col>
      </Reveal>
    </col>
  );
});
