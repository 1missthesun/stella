import { X } from "@/ui/icons";
import { useConnectPlanPill } from "./use-connect-plan-pill";

export function ConnectPlanPill({ conversationId }: { conversationId: string | null }) {
  const pill = useConnectPlanPill(conversationId);
  if (!pill) return null;
  return (
    <div className="connect-plan-pill" role="note">
      <span className="connect-plan-pill__lead">{pill.lead}</span>
      <button type="button" className="connect-plan-pill__action" onClick={pill.open}>
        {pill.action}
      </button>
      <button
        type="button"
        className="connect-plan-pill__dismiss"
        aria-label={pill.dismissLabel}
        onClick={pill.dismiss}
      >
        <X size={12} />
      </button>
    </div>
  );
}
