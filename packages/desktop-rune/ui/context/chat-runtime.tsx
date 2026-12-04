import { useEffect, useRef, type ReactNode } from "react";
import { useFullShellChat } from "@/shell/use-full-shell-chat";
import { ChatComposerContext, ChatRuntimeContext } from "@/context/chat-runtime-context";
import { ChatMessagesContext } from "@/context/chat-messages-context";

type ChatRuntimeProviderProps = {
  activeConversationId: string | null;
  cloudSelectionUnconfirmed: boolean;
  isOnChatRoute: boolean;
  children: ReactNode;
};

export function ChatRuntimeProvider({
  activeConversationId,
  cloudSelectionUnconfirmed,
  isOnChatRoute,
  children,
}: ChatRuntimeProviderProps) {
  const { runtime, messages } = useFullShellChat({
    activeConversationId,
    cloudSelectionUnconfirmed,
    isOnChatRoute,
  });

  // A `stella://ask` request that started Stella (stella.sh's Ask Stella chat): into the composer once
  // the first conversation is set up, after its own draft is restored, so the request isn't overwritten.
  const composer = runtime.composer;
  const askTaken = useRef(false);
  useEffect(() => {
    if (askTaken.current || !activeConversationId) return;
    askTaken.current = true;
    void window.desktop?.website
      ?.takeAsk?.()
      .then((text) => {
        if (text) composer.setMessage(text);
      })
      .catch(() => undefined);
  }, [activeConversationId, composer]);

  return (
    <ChatRuntimeContext.Provider value={runtime}>
      <ChatComposerContext.Provider value={runtime.composer}>
        <ChatMessagesContext.Provider value={messages}>
          {children}
        </ChatMessagesContext.Provider>
      </ChatComposerContext.Provider>
    </ChatRuntimeContext.Provider>
  );
}
