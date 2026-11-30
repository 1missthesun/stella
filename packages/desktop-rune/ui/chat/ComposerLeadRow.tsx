import { memo } from "react";
import { AssistantReplyPeek, type AssistantReplyPeekProps } from "./AssistantReplyPeek";

export const ComposerLeadRow = memo(function ComposerLeadRow({
  replyPeek,
  maxW = 800,
}: {
  replyPeek?: AssistantReplyPeekProps | null;
  maxW?: number;
}) {
  return (
    <col w="full" maxW={maxW}>
      {replyPeek ? (
        <box w="full" h={0}>
          <AssistantReplyPeek {...replyPeek} />
        </box>
      ) : null}
    </col>
  );
});
