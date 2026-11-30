/**
 * Asks the open chat to show part of the conversation in its reply viewer (the focused overlay over
 * the chat), from outside the chat (the activity menu). The chat opens the task `threadId` when it has
 * messages to show, else the loaded message at `seq`, else the task; it never scrolls the timeline.
 */
export type ReplyFocusRequest = {
  conversationId: string;
  seq?: number;
  threadId?: string;
  title: string;
};

type Listener = (request: ReplyFocusRequest) => void;

const listeners = new Set<Listener>();

export function requestReplyFocus(request: ReplyFocusRequest): void {
  for (const listener of listeners) listener(request);
}

export function subscribeReplyFocusRequests(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
