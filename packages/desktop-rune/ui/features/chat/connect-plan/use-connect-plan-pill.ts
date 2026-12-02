import { useCallback, useEffect, useState } from "react";
import { CONNECT_PLAN_OFFER_ENABLED } from "@stella/contracts/connect-plan-offer";
import { isPaidBillingPlan } from "@stella/contracts/billing-plans";
import { useBackendValue } from "@/platform/backend/use-backend-view";
import { useAuthState } from "@/global/auth/BackendAuthProvider";
import { useCloudEngines } from "@/features/cloud/cloud-engines-api";
import { isStellaModelId } from "@/global/settings/lib/engine-model-routing";
import { isSelfHostedServer } from "@/platform/backend/server-discovery";
import { uiState } from "@/platform/ui-state";
import { useT } from "@/shared/i18n";
import { useConnectChoicesShown } from "./choices-shown";
import { connectPlanChatGptOnly, openConnectPlan } from "./connect-plan";

const DISMISSED_KEY = "stella.connectPlan.pillDismissed";
const PREFERENCES_CHANGED_EVENT = "stella:local-model-preferences-changed";

const hasLocalPreferences = (): boolean =>
  typeof window !== "undefined" && Boolean(window.desktop?.system?.getLocalModelPreferences);

/** Whether this computer's assistant runs on Stella's own models (null until known). */
function useLocalOnStella(enabled: boolean): boolean | null {
  const [value, setValue] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const read = () =>
      void window.desktop?.system
        ?.getLocalModelPreferences?.()
        .then((preferences) => {
          if (!live) return;
          setValue(
            Boolean(preferences) &&
              (preferences!.agentRuntimeEngine ?? "default") === "default" &&
              isStellaModelId(preferences!.modelOverrides?.orchestrator ?? ""),
          );
        })
        .catch(() => undefined);
    read();
    window.addEventListener(PREFERENCES_CHANGED_EVENT, read);
    return () => {
      live = false;
      window.removeEventListener(PREFERENCES_CHANGED_EVENT, read);
    };
  }, [enabled]);
  return value;
}

/**
 * The quiet "You're on Starter AI. Have Claude, ChatGPT, or Gemini? Connect for $0 extra"
 * line over the composer while the chat runs on Stella's own AI (paid Stella plans get the
 * plain "Have Claude, ChatGPT, or Gemini? Connect your plan"). Dismissing it is permanent;
 * connecting a plan hides it on its own.
 */
/** Whether the assistant runs on Stella's own AI: this computer's choice, or the account's in a browser. */
export function useOnStellaModel(enabled: boolean): boolean {
  const local = hasLocalPreferences();
  const localOnStella = useLocalOnStella(enabled && local);
  const { isAuthenticated } = useAuthState();
  const engines = useCloudEngines(enabled && !local && isAuthenticated);
  return local ? localOnStella === true : !isAuthenticated || engines?.execution.engine === "stella";
}

export function useConnectPlanPill(conversationId: string | null) {
  const t = useT();
  const [dismissed, setDismissed] = useState(() => Boolean(uiState.getItem(DISMISSED_KEY)));
  const offered = CONNECT_PLAN_OFFER_ENABLED && !dismissed && !isSelfHostedServer();
  const onStella = useOnStellaModel(offered);
  const choicesShown = useConnectChoicesShown(conversationId);
  // Signed out (the trial) or on Free, Stella's AI is the starter one; a paid Stella plan keeps the plain line.
  const { isAuthenticated } = useAuthState();
  const billing = useBackendValue("billing.status", offered && onStella && isAuthenticated ? {} : "skip");
  const starter = !isAuthenticated || (billing != null && !isPaidBillingPlan(billing.plan));

  const dismiss = useCallback(() => {
    uiState.setItem(DISMISSED_KEY, "1");
    setDismissed(true);
  }, []);
  const open = useCallback(() => {
    openConnectPlan({ conversationId, reason: "no-engine" });
  }, [conversationId]);

  if (!offered || !onStella || choicesShown) return null;
  const chatGptOnly = connectPlanChatGptOnly();
  return {
    lead: starter
      ? t(chatGptOnly ? "chat.connectPlan.starterLeadChatGpt" : "chat.connectPlan.starterLead")
      : t(chatGptOnly ? "chat.connectPlan.pillLeadChatGpt" : "chat.connectPlan.pillLead"),
    action: t(starter ? "chat.connectPlan.starterAction" : "chat.connectPlan.pillAction"),
    dismissLabel: t("common.close"),
    open,
    dismiss,
  };
}

export type ConnectPlanPill = NonNullable<ReturnType<typeof useConnectPlanPill>>;
