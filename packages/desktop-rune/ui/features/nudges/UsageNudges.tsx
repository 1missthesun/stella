import { useEffect, useState } from "react";
import { useOnboardingState } from "@/global/onboarding/use-onboarding-state";
import {
  dismissPostOnboardingHint,
  seedPostOnboardingHints,
} from "@/global/onboarding/post-onboarding-hints";
import { platformCapabilities } from "@/platform/capabilities";
import { notify } from "@/features/notifications/notification-store";
import { useT } from "@/shared/i18n";
import {
  finishNudge,
  noteOpenedToday,
  nudgeDue,
  startUsageNudges,
  useUsageNudges,
} from "./usage-nudges-store";

const PHONE_APP_NOTIFICATION_ID = "phone-app-nudge";

const finishPhoneApp = () => {
  finishNudge("phoneApp");
  dismissPostOnboardingHint("connect");
};

const openPhoneDialog = () => {
  void import("@/router").then(({ router }) => {
    void router.navigate({
      to: ".",
      search: (prev) => ({ ...prev, dialog: "connect" }),
    });
  });
};

export function UsageNudges() {
  const t = useT();
  const { completed, hydrated } = useOnboardingState();
  const state = useUsageNudges();
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!hydrated) return;
    startUsageNudges(completed);
    noteOpenedToday();
  }, [completed, hydrated]);

  const phoneDue = completed && platformCapabilities.phoneAccess && nudgeDue(state, "phoneApp");

  useEffect(() => {
    if (!phoneDue || shown) return;
    setShown(true);
    seedPostOnboardingHints();
    notify({
      id: PHONE_APP_NOTIFICATION_ID,
      kind: "info",
      title: t("nudges.phoneApp.title"),
      detail: t("nudges.phoneApp.detail"),
      actions: [
        {
          label: t("global.integrations.getApp.title"),
          primary: true,
          run: () => {
            finishPhoneApp();
            openPhoneDialog();
          },
        },
      ],
      onDismiss: finishPhoneApp,
    });
  }, [phoneDue, shown, t]);

  return null;
}
