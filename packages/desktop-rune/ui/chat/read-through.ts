/**
 * Per chat, the time of the newest message the reader has seen on this device, kept across
 * launches: a phone reopened after the app was closed lands on what came in since, not at the end.
 */
const key = (conversationId: string) => `stella.chat.readThrough:${conversationId}`;

export const storedReadThrough = (conversationId: string | null | undefined): number | null => {
  if (!conversationId) return null;
  try {
    const raw = localStorage.getItem(key(conversationId));
    const at = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
};

export const storeReadThrough = (conversationId: string | null | undefined, at: number): void => {
  if (!conversationId || !Number.isFinite(at)) return;
  try {
    localStorage.setItem(key(conversationId), String(at));
  } catch {
    // Storage full or unavailable: the next open lands at the end, as before.
  }
};
