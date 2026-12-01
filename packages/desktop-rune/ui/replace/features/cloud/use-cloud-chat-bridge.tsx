import { useMemo, type ReactNode } from "react";
import { useCloudChatBridge as useDomCloudChatBridge, type CloudChatBridge } from "@/features/cloud/use-cloud-chat-bridge";
import { CloudConversationStatusTail } from "../../../chat/CloudConversationStatusTail";

export * from "@/features/cloud/use-cloud-chat-bridge";

export function useCloudChatBridge(options: Parameters<typeof useDomCloudChatBridge>[0]): CloudChatBridge {
  const bridge = useDomCloudChatBridge(options);
  const { status, statusMessage, statusRetryable } = bridge.conversation.state;
  const { retryConnection } = bridge.conversation;
  const extraTail = useMemo<ReactNode>(
    () =>
      options.enabled ? (
        <CloudConversationStatusTail status={status} statusMessage={statusMessage} statusRetryable={statusRetryable} retryConnection={retryConnection} />
      ) : null,
    [options.enabled, retryConnection, status, statusMessage, statusRetryable],
  );
  return { ...bridge, extraTail };
}
