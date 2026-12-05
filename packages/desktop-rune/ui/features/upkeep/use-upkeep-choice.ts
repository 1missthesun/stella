import { useCallback, useEffect, useState } from "react";
import type { BackgroundUpkeepAnswer, BackgroundUpkeepChoice } from "@stella/contracts/upkeep";
import { backendClient } from "@/platform/backend/backend-client";
import { useBackendValue } from "@/platform/backend/use-backend-view";
import { useCloudConversationSession } from "@/global/auth/hooks/use-cloud-conversation-session";

const decided = (choice: BackgroundUpkeepChoice | null | undefined): choice is BackgroundUpkeepAnswer =>
  choice === "on" || choice === "off";

/** This computer's choice: undefined while it loads, or where there is no computer (the web). */
function useLocalChoice(): BackgroundUpkeepChoice | null | undefined {
  const [choice, setChoice] = useState<BackgroundUpkeepChoice | null | undefined>(undefined);
  useEffect(() => {
    const api = window.desktop?.upkeep;
    if (!api) return;
    let cancelled = false;
    const read = () =>
      void api
        .getChoice()
        .then((result) => {
          if (!cancelled) setChoice(result.choice);
        })
        .catch(() => undefined);
    read();
    const unsubscribe = api.onChoiceChanged(read);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  return choice;
}

export type UpkeepChoice = {
  /** What holds: the account's answer, else this computer's, else "ask" while a run waits for the question. */
  choice: BackgroundUpkeepChoice | null;
  /** Nothing to show yet: neither this computer's nor the account's choice has loaded. */
  loading: boolean;
  answer: (answer: BackgroundUpkeepAnswer) => Promise<void>;
};

/**
 * Computer cleanup and Memory upkeep's on/off (contracts/upkeep.ts). The account's answer is the one that holds when
 * signed in; this computer keeps its own copy (the only one when signed out), and each fills in the other until both
 * agree.
 */
export function useUpkeepChoice(): UpkeepChoice {
  const local = useLocalChoice();
  const { isCloudConversationReady } = useCloudConversationSession();
  const prefs = useBackendValue("preferences.get", isCloudConversationReady ? {} : "skip");
  // Older servers leave the field out: then only this computer's choice counts.
  const account = isCloudConversationReady && prefs && "backgroundUpkeep" in prefs ? (prefs.backgroundUpkeep ?? null) : undefined;

  useEffect(() => {
    if (account === undefined || local === undefined) return;
    if (decided(account)) {
      if (local !== account) void window.desktop?.upkeep?.setChoice(account).catch(() => undefined);
    } else if (decided(local)) {
      void backendClient.call("preferences.set", { backgroundUpkeep: local }).catch(() => undefined);
    }
  }, [account, local]);

  const answer = useCallback(
    async (next: BackgroundUpkeepAnswer) => {
      const writes: Promise<unknown>[] = [];
      const api = window.desktop?.upkeep;
      if (api) writes.push(api.setChoice(next));
      if (account !== undefined) writes.push(backendClient.call("preferences.set", { backgroundUpkeep: next }));
      if (writes.length === 0) throw new Error("Nowhere to keep the choice.");
      await Promise.all(writes);
    },
    [account],
  );

  const choice = decided(account)
    ? account
    : decided(local)
      ? local
      : account === "ask" || local === "ask"
        ? "ask"
        : null;
  const accountLoading = isCloudConversationReady && prefs === undefined;
  return { choice, loading: (local === undefined && !!window.desktop?.upkeep) || accountLoading, answer };
}
