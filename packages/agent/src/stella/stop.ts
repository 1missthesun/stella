/**
 * pi-durable records a stopped reply only when one had started streaming (it
 * keeps the partial as an `aborted` assistant entry).
 */
import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AssistantEntry, LiveDoc, type Conversation, type Harness } from "@earendil-works/pi-durable";
import { endsStopped, stoppedTurnEntry } from "./stopped-turn.ts";

export async function afterStop(harness: Harness, root: Conversation, context: Context): Promise<void> {
  for (;;) {
    const taskId = (await harness.snapshot(LiveDoc, root.id, context))?.run?.taskId;
    if (taskId === undefined || (await harness.getTask(taskId, context))?.abortRequested !== true) return;
    await harness.waitForTask(taskId, context);
  }
}

/**
 * Stops Stella's turn. `byUser` (the user's Stop here, on a paired device or on another of their devices) also notes
 * in the transcript that what the turn was answering is withdrawn (`stopped-turn.ts`); a turn ended because it moved
 * or lost its lease is not withdrawn.
 */
export async function stopStella(harness: Harness, root: Conversation, context: Context, options: { byUser?: boolean } = {}): Promise<void> {
  const { model } = await root.agent(context);
  await harness.commit(async (tx) => {
    const live = await tx.doc(LiveDoc, root.id);
    if (!live.run) return undefined;
    // Every read comes before the first write (pi-durable refuses reads after one).
    const note = options.byUser === true && !(await endsStopped(tx, root.id));
    if (live.generation?.message) {
      if (note) await tx.appendEntry(root.id, stoppedTurnEntry(Date.now()));
      return undefined;
    }
    const stopped: AssistantMessage = {
      role: "assistant",
      content: [],
      api: "stella-stop",
      provider: model?.provider ?? "stella",
      model: model?.modelId ?? "stopped",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "aborted",
      timestamp: Date.now(),
    };
    await tx.appendEntry(root.id, { kind: AssistantEntry.kind, model: [stopped] });
    if (note) await tx.appendEntry(root.id, stoppedTurnEntry(Date.now()));
    return undefined;
  }, context);
  await root.abort(context);
}
