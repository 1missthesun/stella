import { memo, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { activityIndicatorTransition, selectActivityIndicatorLabel, ACTIVITY_INDICATOR_SPAWN_BEAT_MS, type ActivityIndicatorPhase } from "@stella/contracts/activity-indicator";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { countPausedActivityRows } from "@/features/chat/lib/event-transforms";
import { pickWorkingIndicatorToolPose } from "@/features/chat/working-indicator-state";
import { useWindowFocus } from "@/shared/hooks/use-window-focus";
import { useT, useTPlural } from "@/shared/i18n";
import { StellaCharacter } from "../kit/StellaCharacter";
import { fontSize, look, useTokens } from "../theme";
import { BODY_TEXT, TextScope } from "../kit/compat";
import { useViewport } from "../kit/viewport";
import { useMenuTriggerPress } from "../kit/menu-switch";
import { Panel } from "./topbar/chrome";
import { CHAT_ACTIVITY_SHIMMER_GROUP, TextShimmer } from "../chat/TextShimmer";
import { useUiState } from "@/context/ui-state";
import { useActivityBoard } from "./workspace/ActivityBoard";
import { ACTIVITY_SCALE, ActivityScaleScope, activityMenuSize } from "./workspace/activity-rows";
import { ActivityOverview } from "./sidebar-sections/HomeSection";


const MARK_SIZE_PX = 22;
const LABEL = look(fontSize.sm, 500, { lh: 1.3 });
const LABEL_SHIMMER_MS = 1900;

/** desktop-ui's `ShellTopBarActivity`: Stella's mark in the middle of the bar, what she's doing, and the activity menu. */
export const ShellTopBarActivity = memo(function ShellTopBarActivity({ width, onTriggerWidth }: { width: number; onTriggerWidth?: Dispatch<SetStateAction<number>> }) {
  const t = useT();
  const tk = useTokens();
  const tPlural = useTPlural();
  const chat = useChatRuntime();
  const tasks = chat.conversation.tasks;
  const windowFocused = useWindowFocus();

  const pausedCount = useMemo(() => countPausedActivityRows(tasks), [tasks]);
  const conversationId = useUiState().state.conversationId;
  const board = useActivityBoard(conversationId, tasks);
  // The pill counts what spins under Working in its menu, so its number and the list always agree.
  const running = board.workingEntries;
  const count = running.length;
  const label = selectActivityIndicatorLabel(running, (total) => tPlural("app.chat.activityPill.tasksInProgress", total));
  const needsYouCount = board.board.needsYou.length;
  const [phase, setPhase] = useState<ActivityIndicatorPhase>(count > 0 ? "working" : "idle");
  const [pop, setPop] = useState(0);
  const previousCount = useRef(count);

  useEffect(() => {
    const previous = previousCount.current;
    previousCount.current = count;
    const transition = activityIndicatorTransition(count, previous);
    if (transition === "spawn") {
      setPhase("spawn");
      const timer = window.setTimeout(() => setPhase("working"), ACTIVITY_INDICATOR_SPAWN_BEAT_MS);
      return () => window.clearTimeout(timer);
    }
    if (transition === "settle") {
      setPhase("idle");
      setPop((n) => n + 1);
    }
    return undefined;
  }, [count]);

  const busy = phase !== "idle" && label !== null;
  const hasActivity = busy || pausedCount > 0 || board.itemCount > 0;
  const markState = busy && phase === "working" ? pickWorkingIndicatorToolPose(running[0]?.id ?? "stella") : "idle";

  const [open, setOpen] = useState(false);
  const handleTriggerSize = useCallback(
    (r: { w: number }) => onTriggerWidth?.((w) => (Math.abs(w - r.w) < 0.5 ? w : r.w)),
    [onTriggerWidth],
  );
  const toggleMenu = useCallback(() => setOpen((prev) => !prev), []);
  const openMenu = useCallback(() => setOpen(true), []);
  useMenuTriggerPress("shell-topbar-activity-trigger", hasActivity ? openMenu : undefined);
  const menuW = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).w, open);
  const menuMaxH = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).maxH, open);
  const closeMenu = useCallback(() => {
    setOpen(false);
  }, []);
  useEffect(() => {
    if (!hasActivity && open) closeMenu();
  }, [hasActivity, open, closeMenu]);

  const ariaLabel =
    busy && label
      ? t("app.chat.activityPill.openActivity", { label })
      : pausedCount > 0
        ? t("app.chat.activityPill.openActivity", { label: tPlural("app.chat.activityPill.tasksPaused", pausedCount) })
        : board.itemCount > 0
          ? t("app.chat.activityPill.openActivity", { label: needsYouCount > 0 ? `${needsYouCount} need${needsYouCount === 1 ? "s" : ""} you` : `${board.itemCount} in play` })
          : t("app.chat.activityPill.idle");

  return (
    <row id="shell-topbar-activity" w={width} h="full" minW={0} center windowDrag>
      <row
        id="shell-topbar-activity-trigger"
        role="button"
        label={ariaLabel}
        disabled={!hasActivity}
        focusable={hasActivity}
        hidden={width <= 34}
        onSize={onTriggerWidth ? handleTriggerSize : undefined}
        noWindowDrag
        maxW="100%"
        minW={0}
        h={26}
        px={6}
        gap={7}
        align="center"
        justify="center"
        radius={8}
        hoverGroup
        layout={0.35}
        focusRing={{ width: 2, offset: -2, color: tk.c.ring, radius: 8 }}
        onPress={hasActivity ? toggleMenu : undefined}
      >
        <box key={`pop-${pop}`} shrink={false} enter={pop > 0 ? { scale: 1.18, dur: 0.38, bounce: 0.35 } : undefined}>
          <StellaCharacter size={MARK_SIZE_PX} state={markState} eyeColor={tk.c.surfaceBase} paused={!windowFocused} />
        </box>
        {needsYouCount > 0 && !busy ? <box w={6} h={6} radius={3} fill={tk.c.interactive} shrink={false} enter={{ opacity: 0, dur: 0.18 }} exit={{ opacity: 0, dur: 0.12 }} /> : null}
        {busy && label && width > 96 ? (
          <box key={label} minW={0} shrink enter={{ opacity: 0, dur: 0.18 }} exit={{ opacity: 0, dur: 0.12 }}>
            <TextShimmer text={label} look={LABEL} durationMs={LABEL_SHIMMER_MS} exclusiveGroup={CHAT_ACTIVITY_SHIMMER_GROUP} exclusivePriority={30} />
          </box>
        ) : null}
      </row>
      <Panel id="shell-topbar-activity-menu" anchor="shell-topbar-activity-trigger" open={open} onClose={closeMenu} align="center" gap={6} w={menuW} maxH={menuMaxH} modal>
        <col w="full" maxH={menuMaxH} shrink minH={0} clip={0}>
          <TextScope base={BODY_TEXT}>
            <ActivityScaleScope scale={ACTIVITY_SCALE.desktop}>
              <ActivityOverview onNavigate={closeMenu} />
            </ActivityScaleScope>
          </TextScope>
        </col>
      </Panel>
    </row>
  );
});
