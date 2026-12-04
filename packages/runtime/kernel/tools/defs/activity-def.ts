// The two activity tools, shared by every host (desktop runtime, cloud orchestrator, cloud tasks):
// `steps`, a task's step checklist, and `board`, the orchestrator's board of topics in play.
// Claude Code tasks use their own TaskCreate / TaskUpdate instead of `steps`, read from their stream.
import type { StepOp } from "@stella/contracts/backend/activity";

export const STEPS_TOOL_NAME = "steps";
export const BOARD_TOOL_NAME = "board";

export const STEPS_TOOL_DESCRIPTION =
  "Your step checklist, shown live to the user under this task. For work of 3+ steps, call once with `plan` (3–6 short steps); at each step's end call with `done` (its number) and a ≤12-word `outcome`, alongside your next action. `skip` drops a step; a new `plan` replaces the list and keeps finished steps. Skip it for one-shot work.";

export const STEPS_TOOL_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    plan: {
      type: "array",
      description: "The steps, in order (replaces the list).",
      items: {
        type: "object",
        properties: {
          subject: { type: "string", description: "Imperative, e.g. \"Run the tests\"." },
          activeForm: { type: "string", description: "While running, e.g. \"Running the tests\"." },
        },
        required: ["subject"],
      },
    },
    done: { type: "integer", description: "Number (1-based) of the step just finished." },
    outcome: { type: "string", description: "With `done`: what it found or produced, ≤12 words; never just that the step finished." },
    skip: { type: "integer", description: "Number (1-based) of a step no longer needed." },
  },
};

export const BOARD_TOOL_DESCRIPTION =
  "Your board of this conversation's topics, shown to the user and kept in your context. One batched call per turn, alongside your reply, only when topics changed. Add with `{add, state, note?, tasks?, seq?}`; change with `{id, state?, title?, note?, tasks?}`; remove with `{id, drop: true}`. States: needs_you (a question or proposal waiting on the user), working (a task is on it; put its thread_id in `tasks`, and it shows done once they finish or report; set it working again when you send that task more work on it), parked (discussed, nothing running), done (note the outcome). `seq` is the message # it came up in.";

export const BOARD_TOOL_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    ops: {
      type: "array",
      items: {
        type: "object",
        properties: {
          add: { type: "string", description: "New item's title, ≤60 chars." },
          id: { type: "string", description: "Existing item, e.g. \"b3\"." },
          title: { type: "string" },
          state: { type: "string", enum: ["needs_you", "working", "parked", "done"] },
          note: { type: "string", description: "One line the title doesn't say: the open question, what's left or the outcome. Never \"started\" or the state." },
          tasks: { type: "array", items: { type: "string" }, description: "Linked task thread_ids." },
          seq: { type: "integer", description: "Message # it came up in." },
          drop: { type: "boolean" },
        },
      },
    },
  },
  required: ["ops"],
};

/** A `steps` call's arguments as ops: a new plan first, then skips and the finished step. */
export const stepsArgsToOps = (args: Record<string, unknown>): StepOp[] | { error: string } => {
  // Claude Code's own task tools, read by the host into ops (never offered to a model).
  if (Array.isArray(args.ops)) return args.ops as StepOp[];
  const ops: StepOp[] = [];
  if (Array.isArray(args.plan)) {
    ops.push({
      plan: args.plan.map((entry) =>
        typeof entry === "string"
          ? { subject: entry }
          : {
              subject: String((entry as Record<string, unknown>)?.subject ?? ""),
              ...(typeof (entry as Record<string, unknown>)?.activeForm === "string"
                ? { activeForm: (entry as Record<string, unknown>).activeForm as string }
                : {}),
            },
      ),
    });
  }
  if (typeof args.skip === "number") ops.push({ skip: args.skip });
  if (typeof args.done === "number") {
    ops.push({ done: args.done, ...(typeof args.outcome === "string" ? { outcome: args.outcome } : {}) });
  }
  return ops.length > 0 ? ops : { error: "Give `plan`, `done` or `skip`." };
};

/** What a `steps` call answers: short, so it costs almost nothing. */
export const stepsResultText = (steps: ReadonlyArray<{ subject: string; status: string }>): string => {
  const done = steps.filter((step) => step.status === "done").length;
  const total = steps.filter((step) => step.status !== "skipped").length;
  const current = steps.findIndex((step) => step.status === "in_progress");
  return current >= 0 ? `${done}/${total} done; now step ${current + 1}: ${steps[current]!.subject}` : `${done}/${total} done.`;
};

/** What a `board` call answers: the outcome of each op, ids for new items. */
export const boardResultText = (
  results: ReadonlyArray<{ id?: string; ok: boolean; added?: boolean; dropped?: boolean; error?: string }>,
): string =>
  results
    .map((result) =>
      result.ok ? `${result.id}: ${result.added ? "added" : result.dropped ? "dropped" : "updated"}` : `error${result.id ? ` (${result.id})` : ""}: ${result.error}`,
    )
    .join("\n") || "No ops.";
