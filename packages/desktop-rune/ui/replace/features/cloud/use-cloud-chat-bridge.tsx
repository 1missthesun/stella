import { useMemo, type ReactNode } from "react";
import { useCloudChatBridge as useDomCloudChatBridge, type CloudChatBridge } from "@/features/cloud/use-cloud-chat-bridge";
import { CloudConversationStatusTail } from "../../../chat/CloudConversationStatusTail";
import { useChatComputer } from "../../../global/devices/use-devices";

export * from "@/features/cloud/use-cloud-chat-bridge";

export function useCloudChatBridge(options: Parameters<typeof useDomCloudChatBridge>[0]): CloudChatBridge {
  const bridge = useDomCloudChatBridge(options);
  const { status, statusMessage, statusRetryable } = bridge.conversation.state;
  const { retryConnection } = bridge.conversation;
  // Another computer's chat says where its link stands in ComputerLinkNotice; a cloud "Reconnecting…" would contradict it.
  const computerChat = useChatComputer(options.conversationId) !== null;
  const extraTail = useMemo<ReactNode>(
    () =>
      options.enabled && !computerChat ? (
        <CloudConversationStatusTail status={status} statusMessage={statusMessage} statusRetryable={statusRetryable} retryConnection={retryConnection} />
      ) : null,
    [options.enabled, computerChat, retryConnection, status, statusMessage, statusRetryable],
  );
  return { ...bridge, extraTail };
}
