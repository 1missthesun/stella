import { memo, type ReactNode } from "react";
import { getPlatform } from "@/platform/desktop/platform";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { NotificationBell } from "../features/notifications/NotificationBell";
import { SHELL_TOPBAR_HEIGHT } from "./metrics";
import { ShellTopBarUpdatePill } from "./ShellTopBarUpdatePill";
import { GlobalModelsControl } from "./GlobalModelsControl";
import { ShellTopBarAccount } from "./sidebar/ShellTopBarAccount";
import { SettingsMenuButton } from "./SettingsMenuButton";
import { WindowControls } from "./WindowControls";
import { TopBarScheduleControl } from "./topbar/TopBarUtilityControls";
import { ShellTopBarStellaBubble } from "./topbar/ShellTopBarStellaBubble";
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

/** Top-left Liquid Glass controls: macOS window button (left on macOS) + paired Notifications & Schedule pill. */
const TopBarLeftControls = memo(function TopBarLeftControls({ isMac }: { isMac: boolean }) {
  return (
    <row gap={8} align="center" h="full">
      {isMac ? <WindowControls align="start" /> : null}
      <Capsule px={CAPSULE_PAD} gap={2}>
        <NotificationBell align="start" roomy />
        <TopBarScheduleControl roomy align="start" />
        <ShellTopBarUpdatePill />
      </Capsule>
    </row>
  );
});

/** Top-right merged Liquid Glass pill (Model · Device + Account), plus Window controls on Windows & Linux. */
const TopBarRightControls = memo(function TopBarRightControls({
  isMac,
  onSignIn,
}: {
  isMac: boolean;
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
      {!isMac ? <WindowControls align="end" /> : null}
    </row>
  );
});

/**
 * Full-window floating Liquid Glass top bar (`feat/liquid-glass-v66`):
 * - Left: Window controls (macOS only) + paired Notifications & Schedule pill
 * - Center: slightly larger circular Liquid Glass Stella bubble (icon only)
 * - Right: merged Model · Device + Account pill + Window controls (Windows & Linux)
 */
export const ShellTopBarFull = memo(function ShellTopBarFull({ onSignIn }: { onSignIn?: () => void }) {
  const platform = getPlatform();
  const isMac = platform === "darwin";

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
      <row id="shell-topbar-full-left" grow={1} basis={0} h="full" align="center" justify="start" pl={16} pr={8} minW={0} windowDrag>
        <TopBarLeftControls isMac={isMac} />
      </row>
      <row id="shell-topbar-full-center" h="full" align="center" justify="center" shrink={false} windowDrag>
        <ShellTopBarStellaBubble />
      </row>
      <row id="shell-topbar-full-right" grow={1} basis={0} h="full" align="center" justify="end" pl={8} pr={16} minW={0} windowDrag>
        <TopBarRightControls isMac={isMac} onSignIn={onSignIn} />
      </row>
    </row>
  );
});
