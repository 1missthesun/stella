// The phone's stand-in for desktop-ui's useReadAloud, which the chat column calls with the
// messages it shows. The phone has no "read every reply aloud" setting (the desktop keeps it in
// its own settings; packages/mobile never read every reply), so nothing is read here: the chat's
// messages go to the car screen's voice loop instead (ui/carplay/chat-feed.ts), which reads the
// replies to what was said in the car.

import { useContext, useEffect } from "react";
import type { MessageRecord } from "@stella/contracts/local-chat";
import { ChatRuntimeContext } from "@/context/chat-runtime-context";
import { chatFeed } from "../../../../../../../ui/carplay/chat-feed";

export function useReadAloud(messages: readonly MessageRecord[]): void {
  const conversation = useContext(ChatRuntimeContext)?.conversation;
  const conversationId = conversation?.conversationId ?? null;
  const streaming = Boolean(conversation?.streaming.isStreaming);
  const loading = Boolean(conversation?.history.isInitialLoading);
  useEffect(() => {
    chatFeed.publish({ conversationId, messages, streaming, loading });
  }, [conversationId, messages, streaming, loading]);
  useEffect(() => () => chatFeed.publish(null), []);
}
