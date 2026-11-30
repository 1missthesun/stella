import { placeUnrecordedRows, type ChatRowPlace } from "@stella/contracts/chat-placement";
import type { MessageRecord } from "@stella/contracts/local-chat";

export const assistantOwnerId = (message: MessageRecord): string | undefined => {
  if (message.type !== "assistant_message") return undefined;
  const owner = message.payload?.userMessageId;
  return typeof owner === "string" && owner.length > 0 ? owner : undefined;
};

const keepsItsPlace = (message: MessageRecord): boolean =>
  message.type === "assistant_message" || message.payload?.sendFailed !== undefined;

const placeOf =
  (beforeIds: ReadonlyMap<string, string> | undefined) =>
  (message: MessageRecord): ChatRowPlace => {
    const ownerId = assistantOwnerId(message);
    const sentAfter = message.payload?.sentAfterSequence;
    const beforeId = beforeIds?.get(message._id);
    return {
      id: message._id,
      ...(ownerId ? { ownerId } : {}),
      ...(message.sequence !== undefined ? { sequence: message.sequence } : {}),
      ...(typeof sentAfter === "number" && keepsItsPlace(message)
        ? { afterSequence: sentAfter }
        : {}),
      ...(beforeId ? { beforeId } : {}),
    };
  };

export const placeInConversation = (
  recorded: readonly MessageRecord[],
  unrecorded: readonly MessageRecord[],
  beforeIds?: ReadonlyMap<string, string>,
): MessageRecord[] => placeUnrecordedRows(recorded, unrecorded, placeOf(beforeIds));

export const newestSequence = (messages: readonly MessageRecord[]): number | undefined => {
  let newest: number | undefined;
  for (const { sequence } of messages) {
    if (sequence !== undefined && (newest === undefined || sequence > newest)) newest = sequence;
  }
  return newest;
};

const isShownUserRow = (message: MessageRecord): boolean =>
  message.type === "user_message" &&
  (message.payload?.metadata as { ui?: { visibility?: unknown } } | undefined)?.ui?.visibility !== "hidden";

const entryNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;

/**
 * A message the user sends while Stella is still answering shows at once, below what is there;
 * the record has it after the answer the model finished meanwhile. That answer stays below it,
 * as it appeared. A message sent while Stella was idle carries no mark and nothing moves past it.
 */
export const keepRepliesBelowQueuedMessages = (messages: MessageRecord[]): MessageRecord[] => {
  const placedAfter = new Map<number, MessageRecord[]>();
  const moved = new Set<number>();
  for (const [index, message] of messages.entries()) {
    if (message.type !== "assistant_message") continue;
    const entry = entryNumber(message.payload?.piEntry);
    if (entry === undefined) continue;
    let target = -1;
    for (let next = index + 1; next < messages.length; next += 1) {
      const later = messages[next]!;
      if (!isShownUserRow(later)) continue;
      const sentAfter = entryNumber(later.payload?.sentAfterEntry);
      if (sentAfter === undefined || sentAfter >= entry) break;
      target = next;
    }
    if (target < 0) continue;
    moved.add(index);
    const after = placedAfter.get(target);
    if (after) after.push(message);
    else placedAfter.set(target, [message]);
  }
  if (moved.size === 0) return messages;
  const out: MessageRecord[] = [];
  for (const [index, message] of messages.entries()) {
    if (!moved.has(index)) out.push(message);
    const after = placedAfter.get(index);
    if (after) out.push(...after);
  }
  return out;
};
