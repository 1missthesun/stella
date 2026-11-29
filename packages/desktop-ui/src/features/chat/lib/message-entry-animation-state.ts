import { useCallback, useState, type AnimationEvent } from "react";

const arrivals = new Map<string, number>();

export const recordMessageArrival = (messageId: string): boolean => {
  if (arrivals.has(messageId)) return false;
  arrivals.set(messageId, performance.now());
  return true;
};

/** Whether the message already has an arrival or was recorded as present. */
export const messageArrivalKnown = (messageId: string): boolean => arrivals.has(messageId);

export const recordPresentMessage = (messageId: string): boolean => {
  if (arrivals.has(messageId)) return false;
  arrivals.set(messageId, Number.NEGATIVE_INFINITY);
  return true;
};

/** A sent message the runtime accepted under a new id is the same bubble: it keeps its arrival. */
export const carryMessageArrival = (fromId: string, toId: string): void => {
  const arrivedAt = arrivals.get(fromId);
  if (arrivedAt !== undefined && !arrivals.has(toId)) arrivals.set(toId, arrivedAt);
};

/**
 * Per conversation, the newest journal seq that came in a catch-up (a reconnect's replay, a
 * backfill, what arrived while the app was hidden). Messages up to it were not seen arriving.
 */
const caughtUpThrough = new Map<string, number>();

export const noteCaughtUpRecords = (
  conversationId: string,
  records: readonly { seq: number }[],
): void => {
  let newest = caughtUpThrough.get(conversationId) ?? -1;
  for (const record of records) newest = Math.max(newest, record.seq);
  if (newest >= 0) caughtUpThrough.set(conversationId, newest);
};

export const caughtUpThroughSeq = (
  conversationId: string | null | undefined,
): number => (conversationId ? (caughtUpThrough.get(conversationId) ?? -1) : -1);

/** When each settled landing (rows that came in together, without an entrance) was recorded. */
const settledLandings = new Map<string, number>();

export const recordSettledLanding = (conversationId: string | null | undefined): number => {
  const at = performance.now();
  settledLandings.set(conversationId ?? "", at);
  return at;
};

export const settledLandingAt = (
  conversationId: string | null | undefined,
): number | undefined => settledLandings.get(conversationId ?? "");

export const messageArrivedAt = (messageId: string): number | undefined => {
  const arrivedAt = arrivals.get(messageId);
  return arrivedAt === undefined || arrivedAt === Number.NEGATIVE_INFINITY
    ? undefined
    : arrivedAt;
};

export const useEntrance = (
  arrivedAt: number | undefined,
  durationMs: number,
  animationName: string,
): {
  delayMs: number | null;
  onAnimationEnd: (event: AnimationEvent) => void;
} => {
  const [entrance, setEntrance] = useState<{
    arrivedAt: number;
    delayMs: number | null;
  } | null>(null);
  if (arrivedAt !== undefined && entrance?.arrivedAt !== arrivedAt) {
    const elapsed = performance.now() - arrivedAt;
    setEntrance({ arrivedAt, delayMs: elapsed < durationMs ? -elapsed : null });
  }
  const onAnimationEnd = useCallback(
    (event: AnimationEvent) => {
      if (event.animationName !== animationName) return;
      setEntrance((current) =>
        current && current.delayMs !== null
          ? { ...current, delayMs: null }
          : current,
      );
    },
    [animationName],
  );
  return {
    delayMs:
      entrance && entrance.arrivedAt === arrivedAt ? entrance.delayMs : null,
    onAnimationEnd,
  };
};
