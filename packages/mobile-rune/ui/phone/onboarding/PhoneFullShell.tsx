import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { RouterProvider } from "../../../../desktop-rune/ui/app/route-store";
import { useTheme } from "@/context/theme-context";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { beginFirstRun } from "@/features/welcome/first-run";
import { ThemeBackdrop } from "../../../../desktop-rune/ui/theme";
import { appRouter } from "../../../../desktop-rune/ui/app/routes";
import { dismissLaunchSplash } from "../../../../desktop-rune/ui/shell/launch-splash";
import { AskStellaSelectionChip } from "../../../../desktop-rune/ui/shell/selection/AskStellaSelectionChip";
import { useComputerMode } from "../../computer/computer-mode";
import { OnboardingScreen } from "./OnboardingScreen";
import { phoneOnboarding, usePhoneOnboardingPending } from "./state";

/** desktop-rune's ShellChrome: the theme's gradient behind `full-body`. */
function ShellChrome({ onboarding, children }: { onboarding: boolean; children: ReactNode }) {
  const { gradientMode, gradientColor } = useTheme();
  return (
    <col id="window-shell" w="full" h="full" grow={1} minH={0} clip={0} label={onboarding ? "Onboarding" : undefined}>
      <ThemeBackdrop mode={gradientMode} colorMode={gradientColor} />
      <row id="full-body" w="full" grow={1} minH={0}>
        {children}
      </row>
    </col>
  );
}

function Onboarding() {
  useEffect(() => {
    beginFirstRun();
    dismissLaunchSplash();
  }, []);
  return <OnboardingScreen />;
}

/**
 * A new install meets Stella in the onboarding once it has someone to talk to: signed in (the
 * sign-in screen comes first) or using a paired computer. Then the chat, with her welcome in it.
 */
export function FullShell() {
  const pending = usePhoneOnboardingPending();
  const { hasConnectedAccount, isLoading } = useAuthSessionState();
  const computer = useComputerMode();
  const onboarding = pending && (hasConnectedAccount || computer !== null);
  const waiting = pending && !onboarding && isLoading;

  useLayoutEffect(() => {
    phoneOnboarding.setShown(onboarding);
  }, [onboarding]);
  useEffect(() => () => phoneOnboarding.setShown(false), []);

  return (
    <ShellChrome onboarding={onboarding}>
      {onboarding ? (
        <Onboarding />
      ) : waiting ? null : (
        <>
          <RouterProvider router={appRouter()} />
          <AskStellaSelectionChip />
        </>
      )}
    </ShellChrome>
  );
}
