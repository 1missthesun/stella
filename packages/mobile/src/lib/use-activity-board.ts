import { useEffect, useMemo, useState } from "react";
import {
  boardTaskFinished,
  mergeBoardTaskStatus,
  presentBoard,
  settleFinishedSteps,
  type ActivitySnapshot,
  type BoardTaskStatus,
  type PresentedBoard,
  type TaskStep,
} from "@stella/contracts/backend/activity";
import type { ActivityIndicatorEntry } from "@stella/contracts/activity-indicator";
import { useBackendView } from "./backend";
import { useActivityHubSelector, type ActivityHubData } from "./main-shell-store";
import type { MobileTask } from "../types";

const EMPTY_SNAPSHOT: ActivitySnapshot = { items: [], steps: {}, tasks: {} };
const NO_TASKS: MobileTask[] = [];
const NOW_TICK_MS = 60_000;

const selectConversationId = (hub: ActivityHubData | null) => hub?.conversationId ?? null;
const selectTasks = (hub: ActivityHubData | null) => hub?.tasks ?? NO_TASKS;

const boardTaskStatus = (task: MobileTask): BoardTaskStatus => ({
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
  ...(task.title.trim() ? { title: task.title.trim() } : {}),
  ...((task.resultText ?? task.errorMessage)?.trim() ? { result: (task.resultText ?? task.errorMessage)!.trim() } : {}),
  ...(task.completedAt !== undefined ? { finishedAt: task.completedAt } : {}),
});

export type MobileActivityBoard = {
  conversationId: string | null;
  board: PresentedBoard;
  steps: Readonly<Record<string, readonly TaskStep[]>>;
  tasks: readonly MobileTask[];
  /** Running top-level tasks no shown topic links to. */
  unlinkedRunning: readonly MobileTask[];
  /** What shows under Working (its topics, then those tasks), as the status header counts it. */
  workingEntries: readonly ActivityIndicatorEntry[];
  itemCount: number;
};

/** The open conversation's board (`activity.get`), overlaid with this phone's own view of its tasks. */
export function useActivityBoard(): MobileActivityBoard {
  const conversationId = useActivityHubSelector(selectConversationId);
  const tasks = useActivityHubSelector(selectTasks);
  const view = useBackendView("activity.get", conversationId ? { conversationId } : "skip");
  const snapshot = view.value ?? EMPTY_SNAPSHOT;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => clearInterval(id);
  }, []);
  return useMemo(() => {
    const known: Record<string, BoardTaskStatus> = { ...snapshot.tasks };
    for (const task of tasks) known[task.id] = mergeBoardTaskStatus(snapshot.tasks[task.id], boardTaskStatus(task));
    const board = presentBoard(snapshot.items, known, Math.max(now, Date.now()), snapshot.steps);
    const steps: Record<string, readonly TaskStep[]> = {};
    // A finished task's checklist never spins on a step it left marked running.
    for (const [id, entry] of Object.entries(snapshot.steps))
      if (entry.steps.length > 0) steps[id] = boardTaskFinished(known[id]) ? settleFinishedSteps(entry.steps) : entry.steps;
    const linked = new Set<string>();
    for (const item of [...board.needsYou, ...board.working, ...board.done]) for (const id of item.tasks ?? []) linked.add(id);
    const unlinkedRunning = tasks.filter((task) => task.status === "running" && !task.parentAgentId && !linked.has(task.id));
    const itemCount =
      board.needsYou.length + board.working.length + board.parked.length + board.parkedOlder.length + board.done.length;
    const workingEntries = [
      ...board.working.map((item) => ({ id: `board:${item.id}`, title: item.title })),
      ...unlinkedRunning.map((task) => ({ id: task.id, title: task.title.trim() })),
    ];
    return { conversationId, board, steps, tasks, unlinkedRunning, workingEntries, itemCount };
  }, [conversationId, snapshot, tasks, now]);
}
