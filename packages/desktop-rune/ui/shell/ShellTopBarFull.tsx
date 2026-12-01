import { memo, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { getPlatform } from "@/platform/electron/platform";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { NotificationBell } from "../features/notifications/NotificationBell";
import { SHELL_TOPBAR_HEIGHT } from "./metrics";
import { ShellTopBarActivity } from "./ShellTopBarActivity";
import { ShellTopBarUpdatePill } from "./ShellTopBarUpdatePill";
import { GlobalExecutionTargetControl } from "./GlobalExecutionTargetControl";
import { GlobalModelsControl } from "./GlobalModelsControl";
import { ShellTopBarAccount } from "./sidebar/ShellTopBarAccount";
import { SettingsMenuButton } from "./SettingsMenuButton";
import { WindowControls } from "./WindowControls";
import { ShellTopBarTabs } from "./topbar/ShellTopBarTabs";

const COLUMN_GAP = 8;
const REACH_GAP = 12;
const MARK_TRIGGER = 22 + 12;
const TRIGGER_RELEASE_MS = 500;

/** `grid-template-columns: minmax(0,1fr) minmax(40px, min(30rem, max(40px, 40vw - 200px))) minmax(max-content,1fr)`. */
function columns(width: number, rightContent: number) {
  const middle = Math.max(40, Math.min(480, Math.max(40, width * 0.4 - 200)));
  const free = Math.max(0, width - middle - COLUMN_GAP * 2);
  const right = Math.max(rightContent, free / 2);
  const left = Math.max(0, free - right);
  return { left, middle, right };
}

/** desktop-ui's `useTabStripReach`: the tabs stop short of the measured activity trigger; room it gives back is held until its exit has played. */
function useTriggerRoom(measured: number) {
  const [held, setHeld] = useState(measured);
  useEffect(() => {
    if (measured >= held) {
      if (measured > held) setHeld(measured);
      return undefined;
    }
    const timer = window.setTimeout(() => setHeld(measured), TRIGGER_RELEASE_MS);
    return () => window.clearTimeout(timer);
  }, [measured, held]);
  return Math.max(measured, held);
}

/** The right column's controls; memoized so a live window resize lays them out without rendering them. */
const TopBarControls = memo(function TopBarControls({ isWin, onSignIn, onContent }: { isWin: boolean; onSignIn?: () => void; onContent: Dispatch<SetStateAction<number>> }) {
  const { hasConnectedAccount, isLoading: sessionIsLoading } = useAuthSessionState();
  const pad = isWin ? 0 : 12;
  return (
    <row gap={4} align="center" h="full" onSize={(r) => onContent((w) => (Math.abs(w - (r.w + pad)) < 0.5 ? w : r.w + pad))}>
      <ShellTopBarUpdatePill />
      <GlobalExecutionTargetControl />
      <NotificationBell />
      <GlobalModelsControl placement="topbar" />
      <ShellTopBarAccount onSignIn={onSignIn} />
      {/* The signed-out settings button waits for the stored session too (ShellTopBarAccount). */}
      {!hasConnectedAccount && !sessionIsLoading ? <SettingsMenuButton /> : null}
      {isWin ? <WindowControls useWindowsIcons /> : null}
    </row>
  );
});

/** desktop-ui's `ShellTopBarFull`: tabs on the left, Stella's activity in the middle, controls on the right. */
export const ShellTopBarFull = memo(function ShellTopBarFull({ onSignIn }: { onSignIn?: () => void }) {
  const platform = getPlatform();
  const isMac = platform === "darwin";
  const isWin = platform === "win32";
  const [width, setWidth] = useState(0);
  const [rightContent, setRightContent] = useState(0);
  const [trigger, setTrigger] = useState(MARK_TRIGGER);
  const triggerRoom = useTriggerRoom(trigger);
  const { left, middle, right } = columns(width, rightContent);
  const reach = Math.max(0, Math.floor((middle - Math.min(middle, triggerRoom)) / 2 - REACH_GAP));
  const padLeft = isMac ? 84 : 12;

  return (
    <row
      id="shell-topbar-full"
      absolute={{ left: 0, top: 0, right: 0 }}
      h={SHELL_TOPBAR_HEIGHT}
      align="center"
      gap={COLUMN_GAP}
      raise={80}
      windowDrag
      onSize={(r) => setWidth((w) => (Math.abs(w - r.w) < 0.5 ? w : r.w))}
    >
      <row id="shell-topbar-full-left" w={left + reach} mr={-reach} raise={1} h="full" align="center" gap={8} pl={padLeft} pr={12} minW={0} clip={0} windowDrag>
        <ShellTopBarTabs room={left + reach - padLeft - 12} />
      </row>
      <ShellTopBarActivity width={middle} onTriggerWidth={setTrigger} />
      <row id="shell-topbar-full-right" w={right} h="full" align="center" justify="end" pr={isWin ? 0 : 12} windowDrag>
        <TopBarControls isWin={isWin} onSignIn={onSignIn} onContent={setRightContent} />
      </row>
    </row>
  );
});
