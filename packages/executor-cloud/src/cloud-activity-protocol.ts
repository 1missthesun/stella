// A cloud task's trace (its line and actions, read off its own calls by the executor) goes to its turn
// broker, which keeps it in the account's activity store (`activity.trace`) for every device showing the task.
import type { TraceUpdate } from "@stella/contracts/backend/activity";

export const CLOUD_ACTIVITY_PATH = "/api/cloud/activity";

export type CloudTraceRequest = { turnId: string; trace: TraceUpdate };

/** `steps` answers executors from before the checklist's removal, which read it. */
export type CloudTraceResponse = { ok: true; steps?: readonly never[] } | { ok: false; error: string };
/**
 * A cloud task's steps as they settle during its turn, posted to its turn broker for its log in Stella's cloud, so its
 * thread reads live (`history` with its thread_id) and a stopped turn keeps them. Its own history for the next turn
 * is still written only after the turn's state is saved.
 */
export const CLOUD_STEPS_PATH = "/api/cloud/steps";

/**
 * A step's identity within its turn, the same whether it is sent while the turn runs (`/api/cloud/steps`) or with
 * the whole turn after its state is saved, where ordinals can shift when a long turn is trimmed: an answer by its
 * response id, a tool result by its call, a message that arrived by when and a hash of it, the prompt first, anything
 * else by its ordinal.
 */
export const stepKey = (message: { ordinal: number; role: string; payloadJson: string }): string => {
  if (message.ordinal === 0 && message.role === "user") return "0";
  try {
    const payload = JSON.parse(message.payloadJson) as { responseId?: unknown; toolCallId?: unknown; timestamp?: unknown };
    // A message that reached the task during its turn: when it arrived, and its size.
    if (message.role === "user" && typeof payload.timestamp === "number") {
      return `u:${payload.timestamp}:${stepHash(message.payloadJson)}`;
    }
    if (message.role === "assistant" && typeof payload.responseId === "string" && payload.responseId) {
      return `a:${payload.responseId}`;
    }
    if (message.role === "toolResult" && typeof payload.toolCallId === "string" && payload.toolCallId) {
      return `r:${payload.toolCallId}`;
    }
  } catch {
    // Keyed by its ordinal below.
  }
  return `${message.ordinal}`;
};

/** The note a trimmed long turn's history carries in place of the steps it left out; the log keeps those steps. */
export const trimmedTurnNote = (dropped: number): string =>
  `[${dropped} earlier messages of this long turn were left out of its history to fit.]`;
export const TRIMMED_TURN_NOTE = /^\[\d+ earlier messages of this long turn were left out of its history to fit\.\]$/;

/** A short stable hash of a step's JSON, part of the log key of a message that arrived during the turn. */
export const stepHash = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
};

export type CloudStepsRequest = {
  conversationId: string;
  messages: Array<{ ordinal: number; role: string; payloadJson: string }>;
};
