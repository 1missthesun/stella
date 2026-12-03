import type { MessageRecord } from "@stella/contracts/local-chat";
import { uiState } from "@/platform/ui-state";

/**
 * Where a message was sent when it goes out some time after Send: a dictation sent before its
 * transcript is in. Its bubble shows at Send, below what was there; the message itself is sent,
 * and recorded, only once the transcript is in, so a reply that landed in between is recorded
 * before it. That reply showed below the bubble, though, and stays there: the newest chat record
 * at Send is kept for the message, as a message sent while Stella was busy keeps its own
 * (`keepRepliesBelowQueuedRows`), through the bubble, the send and the recorded message alike.
 */

const KEY_PREFIX = "stella.sentPlaces:";
/** Only the latest few are kept per chat: older ones sit above every reply that could pass them. */
const KEPT_PER_CHAT = 40;

/**
 * The newest record of the chat on screen at Send, and the newest entry of its computer's runtime
 * when a computer runs it (a reply shows from the runtime a moment before it is recorded).
 */
export type SentPlace = { sequence?: number; entry?: number };

const cache = new Map<string, Map<string, SentPlace>>();

const placeNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const sentPlaceOf = (value: unknown): SentPlace | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const sequence = placeNumber((value as SentPlace).sequence);
  const entry = placeNumber((value as SentPlace).entry);
  if (sequence === undefined && entry === undefined) return undefined;
  return { ...(sequence !== undefined ? { sequence } : {}), ...(entry !== undefined ? { entry } : {}) };
};

const read = (conversationId: string): Map<string, SentPlace> => {
  const cached = cache.get(conversationId);
  if (cached) return cached;
  const places = new Map<string, SentPlace>();
  try {
    const stored: unknown = JSON.parse(uiState.getItem(KEY_PREFIX + conversationId) ?? "{}");
    for (const [id, value] of Object.entries(stored as Record<string, unknown>)) {
      const place = sentPlaceOf(value);
      if (place) places.set(id, place);
    }
  } catch {}
  cache.set(conversationId, places);
  return places;
};

export const sentPlaces = {
  /** `messageId` was sent at `sent`. */
  keep(conversationId: string, messageId: string, sent: SentPlace): void {
    const place = sentPlaceOf(sent);
    if (!place) return;
    const places = new Map(read(conversationId));
    places.delete(messageId);
    places.set(messageId, place);
    while (places.size > KEPT_PER_CHAT) places.delete(places.keys().next().value!);
    cache.set(conversationId, places);
    uiState.setItem(KEY_PREFIX + conversationId, JSON.stringify(Object.fromEntries(places)));
  },

  of(conversationId: string | null): ReadonlyMap<string, SentPlace> | undefined {
    if (!conversationId) return undefined;
    const places = read(conversationId);
    return places.size > 0 ? places : undefined;
  },
};

/**
 * The message with the place it was sent at, when one was kept for it: that place wins over the
 * one it was given when it went out, which is later.
 */
export const withSentPlace = (
  message: MessageRecord,
  places: ReadonlyMap<string, SentPlace> | undefined,
): MessageRecord => {
  if (!places || message.type !== "user_message") return message;
  const origin = message.payload?.originUserMessageId;
  const place = places.get(message._id) ?? (typeof origin === "string" ? places.get(origin) : undefined);
  if (!place) return message;
  const { sentAfterEntry, sentAfterSequence, ...payload } = message.payload ?? {};
  if (sentAfterEntry === place.entry && sentAfterSequence === place.sequence) return message;
  return {
    ...message,
    payload: {
      ...payload,
      ...(place.sequence !== undefined ? { sentAfterSequence: place.sequence } : {}),
      ...(place.entry !== undefined ? { sentAfterEntry: place.entry } : {}),
    },
  };
};
