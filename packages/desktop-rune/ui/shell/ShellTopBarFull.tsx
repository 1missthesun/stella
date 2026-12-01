import { memo, type ReactNode } from "react";
import { getPlatform } from "@/platform/electron/platform";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { NotificationBell } from "../features/notifications/NotificationBell";
import { SHELL_TOPBAR_HEIGHT } from "./metrics";
import { ShellTopBarUpdatePill } from "./ShellTopBarUpdatePill";
import { GlobalExecutionTargetControl } from "./GlobalExecutionTargetControl";
import { GlobalModelsControl } from "./GlobalModelsControl";
import { ShellTopBarAccount } from "./sidebar/ShellTopBarAccount";
import { SettingsMenuButton } from "./SettingsMenuButton";
import { WindowControls } from "./WindowControls";
import { TopBarScheduleControl, TopBarUpdatesControl } from "./topbar/TopBarUtilityControls";
import { chromeGlass, GlassSheen } from "./glass";
import { useTokens } from "../theme";
import type { BoxProps } from "../../host/rune-jsx/props";

const CAPSULE_H = 32;
const CAPSULE_PAD = 3;

function Capsule({ children, ...props }: BoxProps & { children: ReactNode }) {
  const m = chromeGlass(useTokens()).controls;
  return (
    <row h={CAPSULE_H} radius={CAPSULE_H / 2} align="center" windowDrag {...props} fx={m.fx} fill={m.fill} border={m.border} shadows={m.shadows}>
      <GlassSheen radius={CAPSULE_H / 2} />
      {children}
    </row>
  );
}

/** Top-left utility icons inside a floating Liquid Glass capsule: Updates, Notifications, Schedule, Device. */
const TopBarUtilityCapsule = memo(function TopBarUtilityCapsule() {
  return (
    <row gap={6} align="center" h="full">
      <Capsule px={CAPSULE_PAD} gap={4}>
        <TopBarUpdatesControl roomy align="start" />
        <NotificationBell align="start" roomy />
        <TopBarScheduleControl roomy align="start" />
        <GlobalExecutionTargetControl align="start" roomy />
        <ShellTopBarUpdatePill />
      </Capsule>
    </row>
  );
});

/** Top-right session controls inside a floating Liquid Glass capsule: Models and Account. */
const TopBarRightControls = memo(function TopBarRightControls({
  isWin,
  onSignIn,
}: {
  isWin: boolean;
  onSignIn?: () => void;
}) {
  const { hasConnectedAccount, isLoading: sessionIsLoading } = useAuthSessionState();
  return (
    <row gap={8} align="center" h="full">
      <Capsule px={CAPSULE_PAD} gap={2}>
        <GlobalModelsControl placement="topbar" />
        <ShellTopBarAccount onSignIn={onSignIn} />
        {!hasConnectedAccount && !sessionIsLoading ? <SettingsMenuButton /> : null}
      </Capsule>
      {isWin ? <WindowControls useWindowsIcons /> : null}
    </row>
  );
});

/**
 * Full-window floating Liquid Glass top bar:
 * utilities top-left, open draggable center, Models + Account top-right.
 */
export const ShellTopBarFull = memo(function ShellTopBarFull({ onSignIn }: { onSignIn?: () => void }) {
  const platform = getPlatform();
  const isMac = platform === "darwin";
  const isWin = platform === "win32";
  const padLeft = isMac ? 84 : 12;

  return (
    <row
      id="shell-topbar-full"
      absolute={{ left: 0, top: 0, right: 0 }}
      h={SHELL_TOPBAR_HEIGHT}
      align="center"
      justify="between"
      raise={80}
      windowDrag
    >
      <row id="shell-topbar-full-left" h="full" align="center" pl={padLeft} pr={8} minW={0} windowDrag>
        <TopBarUtilityCapsule />
      </row>
      <box grow={1} h="full" windowDrag />
      <row id="shell-topbar-full-right" h="full" align="center" justify="end" pr={isWin ? 0 : 12} windowDrag>
        <TopBarRightControls isWin={isWin} onSignIn={onSignIn} />
      </row>
    </row>
  );
});
