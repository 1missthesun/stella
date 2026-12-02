import { type ReactNode } from "react";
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
