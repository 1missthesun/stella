import * as Effect from "effect/Effect";
import {
  LONG_RUN_STALL_CHECK_MS,
  longRunCheckInAt,
  longRunProgressOf,
  STALLED_RESETS_TOLD,
} from "@stella/contracts/long-run";
import { CLOUD_AGENT_MESSAGE_PATH, type CloudAgentMessageRequest } from "./cloud-agent-message-protocol.js";

type StreamEvent = Record<string, unknown>;

export type CloudLongRunWatch = {
  /** Every Claude Code stream event of the run: its tool calls and compactions are counted. */
  observe: (event: StreamEvent) => void;
  /** A context handoff this run accepted. */
  handedOff: () => void;
  end: () => void;
};

const toolCallsIn = (event: StreamEvent): number => {
  if (event.type !== "assistant" || event.parent_tool_use_id != null || event.isReplay === true) return 0;
  const content = (event.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content)
    ? content.filter((block) => (block as { type?: unknown } | null)?.type === "tool_use").length
    : 0;
};

/**
 * A cloud task's run, watched as a computer watches one (agent `watchLongRun`): its starter hears when it has worked
 * without a break for an hour (then 2, 4 and 8 hours, and every 8 hours after), and once if its context keeps
 * resetting with almost no tool calls in between. The owner words the notice and sends it to the starter; nothing is
 * stopped.
 */
export const watchCloudLongRun = (args: {
  turnId: string;
  post: (route: string, body: unknown) => Promise<Response>;
  startedAt?: number;
}): CloudLongRunWatch => {
  const startedAt = args.startedAt ?? Date.now();
  const marks: Array<"tool" | "reset"> = [];
  let checkIns = 0;
  let stallTold = false;
  let ended = false;
  let timer: { interruptUnsafe: () => void } | undefined;

  const tick = async (): Promise<void> => {
    const ranMs = Date.now() - startedAt;
    const index = checkIns;
    const due = ranMs >= longRunCheckInAt(index);
    if (due) checkIns += 1;
    const progress = longRunProgressOf(marks);
    const stalled = !stallTold && progress.stalledResets >= STALLED_RESETS_TOLD;
    if ((!due && !stalled) || ended) return;
    if (stalled) stallTold = true;
    const request: CloudAgentMessageRequest = {
      turnId: args.turnId,
      notice: {
        key: `long-run:${stalled ? "stalled" : index}`,
        ranMs,
        ...progress,
        ...(stalled ? { stalled: true as const } : {}),
      },
    };
    await args.post(CLOUD_AGENT_MESSAGE_PATH, request);
  };

  const arm = (): void => {
    if (ended) return;
    const untilDue = Math.max(0, startedAt + longRunCheckInAt(checkIns) - Date.now());
    const delay = stallTold ? untilDue : Math.min(untilDue, LONG_RUN_STALL_CHECK_MS);
    timer = Effect.runFork(
      Effect.sleep(delay).pipe(
        Effect.andThen(Effect.promise(() => tick().catch(() => undefined))),
        Effect.andThen(Effect.sync(arm)),
      ),
    );
  };
  arm();

  return {
    observe: (event) => {
      for (let count = toolCallsIn(event); count > 0; count -= 1) marks.push("tool");
      if (event.type === "system" && event.subtype === "compact_boundary" && event.isReplay !== true) marks.push("reset");
    },
    handedOff: () => {
      marks.push("reset");
    },
    end: () => {
      ended = true;
      timer?.interruptUnsafe();
      timer = undefined;
    },
  };
};
