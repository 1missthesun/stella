import { memo } from "react";
import {
  AssistantReplyPeek,
  type AssistantReplyPeekProps,
} from "@/app/chat/AssistantReplyPeek";

type ComposerLeadRowProps = {
  replyPeek?: AssistantReplyPeekProps | null;
};

export const ComposerLeadRow = memo(function ComposerLeadRow({
  replyPeek,
}: ComposerLeadRowProps) {
  return (
    <div className="composer-context-peek-anchor">
      {replyPeek ? <AssistantReplyPeek {...replyPeek} /> : null}
    </div>
  );
});
