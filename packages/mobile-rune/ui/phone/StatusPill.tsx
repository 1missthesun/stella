import { memo, useEffect, useMemo, useRef, useState } from "react";
import { activityIndicatorTransition, selectActivityIndicatorLabel, ACTIVITY_INDICATOR_SPAWN_BEAT_MS, type ActivityIndicatorPhase } from "@stella/contracts/activity-indicator";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { countPausedActivityRows, deriveRunningActivityIndicatorEntries } from "@/features/chat/lib/event-transforms";
import { pickWorkingIndicatorToolPose } from "@/features/chat/working-indicator-state";
import { useT, useTPlural } from "@/shared/i18n";
import { StellaCharacter } from "../../../desktop-rune/ui/kit/StellaCharacter";
import { useTokens } from "../../../desktop-rune/ui/theme";
import { APP_TEXT, TextScope } from "../../../desktop-rune/ui/kit/compat";
import { ActivityOverview } from "../../../desktop-rune/ui/shell/sidebar-sections/HomeSection";
import { useActivityBoard } from "../../../desktop-rune/ui/shell/workspace/ActivityBoard";
import { ACTIVITY_SCALE, ActivityScaleScope, activityMenuSize } from "../../../desktop-rune/ui/shell/workspace/activity-rows";
import { useViewport } from "../../../desktop-rune/ui/kit/viewport";
import { useUiState } from "@/context/ui-state";
import { Panel } from "../../../desktop-rune/ui/shell/topbar/chrome";
import { GlassSheen } from "../../../desktop-rune/ui/shell/glass";
import { CHAT_ACTIVITY_SHIMMER_GROUP, TextShimmer } from "../../../desktop-rune/ui/chat/TextShimmer";
import { phoneGlass, rt } from "./rn";

// packages/mobile's StellaStatusHeader: Stella's mark in a round glass pill in the middle of the
// top bar, which widens into a capsule with what she's doing while she works (StatusPill: 44 pt
// tall, the mark inset 7 pt; at rest the soft StellaMarkHero, while working the star). Pressed while
// she works, or while the board has topics, it opens the activity menu out of itself: the screen's
// width but 8 pt from each side, at the React Native activity sheet's row and text sizes.

const HEIGHT = 44;
const INSET = 7;
const MARK = HEIGHT - INSET * 2;
const LABEL = rt(15, 600, -0.2);
/** When the menu has grown to its size: its glass morph (`MORPH_SPRING` in desktop-rune/engine/src/fx.rs) has settled. */
const MENU_OPENED_MS = 450;

export const StatusPill = memo(function StatusPill({ maxWidth, paused = false }: { maxWidth: number; paused?: boolean }) {
  const t = useT();
  const tk = useTokens();
  const tPlural = useTPlural();
  const chat = useChatRuntime();
  const tasks = chat.conversation.tasks;
  const running = useMemo(() => deriveRunningActivityIndicatorEntries(tasks), [tasks]);
  const count = running.length;
  const label = selectActivityIndicatorLabel(running, (total) => tPlural("app.chat.activityPill.tasksInProgress", total));
  const pausedCount = useMemo(() => countPausedActivityRows(tasks), [tasks]);
  const board = useActivityBoard(useUiState().state.conversationId, tasks);
  const [phase, setPhase] = useState<ActivityIndicatorPhase>(count > 0 ? "working" : "idle");
  const [pop, setPop] = useState(0);
  const previous = useRef(count);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const before = previous.current;
    previous.current = count;
    const transition = activityIndicatorTransition(count, before);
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
  // Like the desktop's mark: the board alone (a topic that needs him, with nothing running) opens it too.
  const hasActivity = busy || pausedCount > 0 || board.itemCount > 0;
  useEffect(() => {
    if (!hasActivity) setOpen(false);
  }, [hasActivity]);
  const menuW = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.phone, w, h).w, open);
  const menuMaxH = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.phone, w, h).maxH, open);
  const markState = busy && phase === "working" ? pickWorkingIndicatorToolPose(running[0]?.id ?? "stella") : "idle";
  const m = phoneGlass(tk);
  const showLabel = busy && label !== null && maxWidth > HEIGHT * 2;
  const needsYouCount = board.board.needsYou.length;
  const ariaLabel =
    busy && label
      ? t("app.chat.activityPill.openActivity", { label })
      : board.itemCount > 0
        ? t("app.chat.activityPill.openActivity", { label: needsYouCount > 0 ? `${needsYouCount} need${needsYouCount === 1 ? "s" : ""} you` : `${board.itemCount} in play` })
        : t("app.chat.activityPill.idle");

  return (
    <>
      <row
        id="phone-status-pill"
        role="button"
        label={ariaLabel}
        focusable={hasActivity}
        h={HEIGHT}
        minW={HEIGHT}
        maxW={maxWidth}
        pl={INSET}
        pr={showLabel ? 16 : INSET}
        gap={8}
        align="center"
        radius={HEIGHT / 2}
        fx={m.fx}
        fill={m.fill}
        border={m.border}
        layout={0.4}
        pressScale={hasActivity ? 0.95 : undefined}
        onPress={hasActivity ? () => setOpen((o) => !o) : undefined}
      >
        <GlassSheen radius={HEIGHT / 2} />
        <box key={`pop-${pop}`} w={MARK} h={MARK} center shrink={false} enter={pop > 0 ? { scale: 1.18, dur: 0.38, bounce: 0.35 } : undefined}>
          <StellaCharacter size={MARK} state={markState} eyeColor={tk.c.background} paused={paused} />
        </box>
        {showLabel ? (
          <box key={label} minW={0} shrink enter={{ opacity: 0, dur: 0.18 }} exit={{ opacity: 0, dur: 0.12 }}>
            <TextShimmer text={label!} look={LABEL} active={!paused} durationMs={1900} exclusiveGroup={CHAT_ACTIVITY_SHIMMER_GROUP} exclusivePriority={30} />
          </box>
        ) : null}
      </row>
      <Panel id="phone-status-pill-menu" anchor="phone-status-pill" open={open} onClose={() => setOpen(false)} align="center" gap={-HEIGHT} w={menuW} maxH={menuMaxH}>
        <col w="full" maxH={menuMaxH} shrink minH={0} clip={0}>
          <TextScope base={APP_TEXT}>
            <ActivityScaleScope scale={ACTIVITY_SCALE.phone}>
              <ActivityOverview onNavigate={() => setOpen(false)} firstFill={{ height: menuMaxH, restAfterMs: MENU_OPENED_MS }} />
            </ActivityScaleScope>
          </TextScope>
        </col>
      </Panel>
    </>
  );
});
