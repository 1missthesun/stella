import type { CloudConversationView } from "@/features/cloud/use-conversation";

const TAIL_MAX_W = 672;
const TEXT = "rgba(255, 255, 255, 0.68)";
const BORDER = "rgba(255, 255, 255, 0.1)";
const FILL = "rgba(255, 255, 255, 0.035)";
const HOVER_TEXT = "#ffffff";

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <row role="status" w="full" align="center" justify="between" gap={12} py={8 + 1} px={10 + 1} border={BORDER} radius={10} fill={FILL}>
      {children}
    </row>
  );
}

/**
 * desktop-ui's `CloudConversationStatusTail` (inside `use-cloud-chat-bridge`): the notice under the
 * timeline when the chat can't connect and won't on its own (where the history ends is shown at its
 * top, by ChatTimeline). A dropped connection says nothing: it comes back by itself and what it
 * missed lands as a reply does, so a card there would only linger and then pull the list as it went.
 */
export function CloudConversationStatusTail({
  status,
  statusMessage,
  statusRetryable,
  retryConnection,
  status,
  statusMessage,
  statusRetryable,
  retryConnection,
}: {
  status: CloudConversationView["state"]["status"];
  statusMessage: CloudConversationView["state"]["statusMessage"];
  statusRetryable: CloudConversationView["state"]["statusRetryable"];
  retryConnection: CloudConversationView["retryConnection"];
}) {
  if (status !== "blocked") return null;
  return (
    <col w="full" maxW={TAIL_MAX_W} selfAlign="center" mt={4} gap={8}>
      <Notice>
        <text minW={0} shrink size={12} color={TEXT}>
          {statusMessage ?? "Can't reach Stella's cloud."}
        </text>
        {statusRetryable ? (
          <box role="button" label="Retry" focusable cursor="pointer" shrink={false} hoverColor={HOVER_TEXT} onPress={retryConnection}>
            <text size={12} weight={600} color={TEXT}>
              Retry
            </text>
          </box>
        ) : null}
      </Notice>
    </col>
  );
}
