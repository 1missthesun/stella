import type { AgentMessage } from "@stella/runtime/kernel/agent-core/types.js";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { CLOUD_STEPS_PATH, type CloudStepsRequest } from "./cloud-activity-protocol.js";

/** Quiet after the last stream event before the settled steps are posted, and the longest a step waits regardless. */
const SETTLE_MS = 2_000;
const MAX_WAIT_MS = 10_000;
const BATCH_BYTES = 1024 * 1024;

const scheduleTimer = (ms: number, onFire: () => void): (() => void) => {
  const fiber = Effect.runFork(Effect.sleep(ms).pipe(Effect.andThen(Effect.sync(onFire))));
  return () => {
    void Effect.runFork(Fiber.interrupt(fiber));
  };
};

/** The same step's identity in every post of the turn (its log key is built from the same fields by the broker). */
const identity = (message: AgentMessage, index: number): string => {
  const fields = message as { role: string; responseId?: unknown; toolCallId?: unknown; timestamp?: unknown };
  if (index === 0) return "prompt";
  if (fields.role === "assistant" && typeof fields.responseId === "string" && fields.responseId) return `a:${fields.responseId}`;
  if (fields.role === "toolResult" && typeof fields.toolCallId === "string" && fields.toolCallId) return `r:${fields.toolCallId}`;
  return `${fields.role}:${String(fields.timestamp)}:${JSON.stringify(message).length}`;
};

/**
 * Posts a cloud task's steps to its log in Stella's cloud as they settle during the turn, so its thread reads live and a
 * stopped turn keeps what it did. The turn's own history (and its log's record of the whole turn) is still written once
 * the turn's state is saved; the log keeps the first copy of each step.
 */
export const liveThreadSteps = (post: (route: string, body: unknown) => Promise<Response>, threadId: string) => {
  let read: (() => AgentMessage[]) | undefined;
  let cancelTimer: (() => void) | undefined;
  let waitingSince: number | undefined;
  let chain: Promise<void> = Promise.resolve();
  let closed = false;
  const sent = new Set<string>();

  const flush = (): Promise<void> => {
    cancelTimer?.();
    cancelTimer = undefined;
    waitingSince = undefined;
    chain = chain
      .then(async () => {
        const fresh = (read?.() ?? []).flatMap((message, ordinal) => {
          const id = identity(message, ordinal);
          return sent.has(id) ? [] : [{ id, row: { ordinal, role: message.role, payloadJson: JSON.stringify(message) } }];
        });
        let batch: typeof fresh = [];
        let bytes = 0;
        const send = async () => {
          if (batch.length === 0) return true;
          const request: CloudStepsRequest = { conversationId: threadId, messages: batch.map((step) => step.row) };
          const response = await post(CLOUD_STEPS_PATH, request);
          if (!response.ok) return false;
          for (const step of batch) sent.add(step.id);
          batch = [];
          bytes = 0;
          return true;
        };
        for (const step of fresh) {
          if (batch.length > 0 && bytes + step.row.payloadJson.length > BATCH_BYTES && !(await send())) return;
          batch.push(step);
          bytes += step.row.payloadJson.length;
        }
        await send();
      })
      .catch(() => undefined);
    return chain;
  };

  return {
    /** A stream event arrived; `next` reads the settled steps when they are posted. */
    changed(next: () => AgentMessage[]): void {
      read = next;
      if (closed) return;
      const now = Date.now();
      waitingSince ??= now;
      if (now - waitingSince >= MAX_WAIT_MS) {
        void flush();
        return;
      }
      cancelTimer?.();
      cancelTimer = scheduleTimer(SETTLE_MS, () => void flush());
    },
    /** The run ended: posts what settled since the last post, then stops. */
    async close(): Promise<void> {
      if (closed) return await chain;
      closed = true;
      await flush();
    },
  };
};
