/**
 * A task that keeps working is never cut off for running long or handing its context over many times. Its starter is
 * told instead, so it can look and decide: once the task has worked without a break for an hour (then at 2, 4 and 8
 * hours, and every 8 hours after), and once if its context keeps resetting while it gets almost nothing done.
 */
export const LONG_RUN_CHECK_IN_MS = [60 * 60_000, 2 * 60 * 60_000, 4 * 60 * 60_000, 8 * 60 * 60_000] as const;
const LONG_RUN_REPEAT_MS = 8 * 60 * 60_000;

/** How often a running task is looked at for resets that make no progress. */
export const LONG_RUN_STALL_CHECK_MS = 10 * 60_000;
/** A reset with fewer tool calls than this since the one before made almost no progress. */
export const STALLED_RESET_TOOL_CALLS = 3;
/** This many such resets in a run is worth telling the starter about. */
export const STALLED_RESETS_TOLD = 3;

/** When check-in `index` (0 for the first) is due, counted from the run's start. */
export const longRunCheckInAt = (index: number): number =>
  index < LONG_RUN_CHECK_IN_MS.length
    ? LONG_RUN_CHECK_IN_MS[index]!
    : LONG_RUN_CHECK_IN_MS[LONG_RUN_CHECK_IN_MS.length - 1]! + (index - LONG_RUN_CHECK_IN_MS.length + 1) * LONG_RUN_REPEAT_MS;

export type LongRunProgress = {
  /** Tool calls this run. */
  toolCalls: number;
  /** Context handoffs (and compactions) this run. */
  resets: number;
  /** Resets that came with fewer than `STALLED_RESET_TOOL_CALLS` tool calls since the one before. */
  stalledResets: number;
};

/**
 * Counts a run's progress from its entries in order: `tool` for each tool result, `reset` for each context handoff or
 * compaction boundary.
 */
export const longRunProgressOf = (marks: Iterable<"tool" | "reset">): LongRunProgress => {
  let toolCalls = 0;
  let resets = 0;
  let stalledResets = 0;
  let sinceReset = 0;
  for (const mark of marks) {
    if (mark === "tool") {
      toolCalls += 1;
      sinceReset += 1;
      continue;
    }
    resets += 1;
    if (sinceReset < STALLED_RESET_TOOL_CALLS) stalledResets += 1;
    sinceReset = 0;
  }
  return { toolCalls, resets, stalledResets };
};

const duration = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** What a task's starter is sent when the task has worked without a break for a long time, or resets without progress. */
export const longRunCheckInText = (args: {
  threadId: string;
  description: string;
  ranMs: number;
  progress: LongRunProgress;
  stalled?: boolean;
}): string => {
  const name = `"${args.description.replace(/\s+/g, " ").trim().slice(0, 120)}" (${args.threadId})`;
  const counts = `${plural(args.progress.toolCalls, "tool call")}, ${plural(args.progress.resets, "context handoff")}`;
  return args.stalled
    ? [
        `[Long run] Automatic notice, not written by the task: ${name} has handed its context over ${plural(args.progress.resets, "time")} in ${duration(args.ranMs)}, ${args.progress.stalledResets} of them with almost no tool calls in between (${counts} this run). It may be going round in circles.`,
        "Check it with agent_status. Let it carry on, send_message it a nudge, or stop_agent it. Nothing stops it for this; this notice comes once per run.",
      ].join("\n")
    : [
        `[Long run] Automatic notice, not written by the task: ${name} has been working without a break for ${duration(args.ranMs)} (${counts} this run).`,
        "Check it with agent_status. Let it carry on, or stop_agent it. Nothing stops it for running long; you hear about it again if it is still at it later.",
      ].join("\n");
};
