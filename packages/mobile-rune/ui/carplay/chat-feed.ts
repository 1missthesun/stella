// The chat the phone has open, for the car screen's voice loop (CarPlayBridge): its messages and
// whether a reply is being made. The chat column publishes it from where it reads them aloud
// (js/ui-replace/features/voice/services/read-aloud/use-read-aloud.ts), so the car hears the
// same conversation the phone shows, and a car message goes to it the way the composer's does
// (`stella:send-message`, which that chat's runtime sends).

import { useSyncExternalStore } from "react";
import type { MessageRecord } from "@stella/contracts/local-chat";

export type ChatFeed = {
  conversationId: string | null;
  messages: readonly MessageRecord[];
  /** A turn is running (the reply may still be coming, a message or several). */
  streaming: boolean;
  /** The chat's history is still loading: what's there isn't all of it yet. */
  loading: boolean;
};

let feed: ChatFeed | null = null;
const listeners = new Set<() => void>();

export const chatFeed = {
  get: (): ChatFeed | null => feed,
  publish(next: ChatFeed | null) {
    if (
      feed === next ||
      (feed && next && feed.conversationId === next.conversationId && feed.messages === next.messages && feed.streaming === next.streaming && feed.loading === next.loading)
    ) {
      return;
    }
    feed = next;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export const useChatFeed = (): ChatFeed | null => useSyncExternalStore(chatFeed.subscribe, chatFeed.get, chatFeed.get);
