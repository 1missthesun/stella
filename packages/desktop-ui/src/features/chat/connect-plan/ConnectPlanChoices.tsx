import { BrandIcon } from "@/ui/brand-icon";
import type { ConnectPlanOptionId } from "./connect-plan-types";
import { useConnectPlanChoices } from "./use-connect-plan-choices";
import "./connect-plan.css";

/** Claude / ChatGPT / Gemini buttons under a message; a tap starts that plan's sign-in over the composer. */
export function ConnectPlanChoices({
  conversationId,
  recommended,
  continueAfter,
}: {
  conversationId: string | null;
  recommended?: ConnectPlanOptionId;
  continueAfter: boolean;
}) {
  const plan = useConnectPlanChoices({ conversationId, ...(recommended ? { recommended } : {}), continueAfter });
  if (!plan) return null;
  return (
    <div className="connect-plan__plans connect-plan__plans--message" role="group" aria-label={plan.label} data-testid="connect-plan-choices">
      {plan.choices.map((choice) => (
        <button key={choice.id} type="button" className="connect-plan__plan" data-option={choice.id} onClick={() => plan.choose(choice.id)}>
          <BrandIcon brand={choice.brand} size={18} />
          <span className="connect-plan__plan-label">{choice.label}</span>
        </button>
      ))}
    </div>
  );
}
