import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { steadyNow } from "@stella/contracts/server-clock";
import { computeStillStatus } from "@stella/contracts/working-status";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { useUiState } from "@/context/ui-state";
import { countPausedActivityRows, deriveRunningActivityIndicatorEntries } from "@/features/chat/lib/event-transforms";
import {
  buildInlineWorkingIndicatorProps,
  getWorkingIndicatorCharacterState,
  getWorkingIndicatorDisplayStatus,
  getWorkingIndicatorThinkingText,
  pickWorkingIndicatorToolPose,
  INLINE_WORKING_INDICATOR_MIN_VISIBLE_MS,
  WORKING_INDICATOR_COMPACTING_TEXT,
  WORKING_INDICATOR_LONG_THINKING_MS,
  WORKING_INDICATOR_LONG_TOOL_MS,
  WORKING_INDICATOR_POSE_ROTATE_MS,
  WORKING_INDICATOR_THINKING_LABEL_MS,
  type InlineWorkingIndicatorMountProps,
  type WorkingIndicatorCharacterState,
} from "@/features/chat/working-indicator-state";
import { useDocumentVisible } from "@/shared/hooks/use-document-visible";
import { useMinimumVisibleValue } from "@/shared/hooks/use-minimum-visible-value";
import { useT, useTPlural } from "@/shared/i18n";
import { Icon, withStroke, type IconData } from "../kit";
import { StellaCharacter } from "../kit/StellaCharacter";
import { BODY_TEXT, TextScope } from "../kit/compat";
import { useViewport } from "../kit/viewport";
import { ActivityOverview } from "../shell/sidebar-sections/HomeSection";
import { Panel } from "../shell/topbar/chrome";
import { chromeGlass, GlassSheen } from "../shell/glass";
import { useActivityBoard } from "../shell/workspace/ActivityBoard";
import { ACTIVITY_SCALE, ActivityScaleScope, activityMenuSize } from "../shell/workspace/activity-rows";
import { derive, look, mixOklch, useTokens, type Tokens } from "../theme";
import { COMPOSER_CAPPED_PAD_X, COMPOSER_MAX_W, COMPOSER_NARROW_W } from "./Composer";
import { COMPOSER_OUTER_ADD_SIZE } from "./ComposerPrimitives";
import { SwapText } from "./SwapText";
import { CHAT_ACTIVITY_SHIMMER_GROUP } from "./TextShimmer";
import { INDICATOR_STOP_ICON } from "./stop-icon";

/** Crisp bulleted task-list icon matching the above-composer Tasks pill. */
const TASKS_LIST_ICON: IconData = {
  name: "composer-activity/tasks-list",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><line x1="9" y1="6.5" x2="20" y2="6.5"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="17.5" x2="20" y2="17.5"/><circle cx="4.75" cy="6.5" r="1" fill="currentColor" stroke="none"/><circle cx="4.75" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.75" cy="17.5" r="1" fill="currentColor" stroke="none"/></g>`,
};

const CHEVRON_UP_ICON: IconData = {
  name: "composer-activity/chevron-up",
  view: 24,
  body: `<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m18 15-6-6-6 6"/>`,
};

const CHEVRON_DOWN_ICON: IconData = {
  name: "composer-activity/chevron-down",
  view: 24,
  body: `<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6"/>`,
};

const STRETCH_MARKS_MS = [
  WORKING_INDICATOR_THINKING_LABEL_MS,
  WORKING_INDICATOR_LONG_THINKING_MS,
  WORKING_INDICATOR_LONG_TOOL_MS,
];

function activityRowLook(t: Tokens) {
  return derive(t, "composer-activity-row", (t) => ({
    hover: mixOklch(t.c.foreground, t.dark ? 7 : 5.5, "transparent"),
    open: mixOklch(t.c.foreground, t.dark ? 11.5 : 9, "transparent"),
  }));
}

function newReasoningSeed(): string {
  return `${Date.now()}-${Math.random()}`;
}

function useStretchElapsedMs(stretch: string | null): number {
  const [started, setStarted] = useState<{ stretch: string; at: number } | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (stretch === null) {
      setStarted(null);
      return;
    }
    setStarted({ stretch, at: steadyNow() });
    const timers = STRETCH_MARKS_MS.map((ms) => setTimeout(() => setTick((tick) => tick + 1), ms));
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [stretch]);
  if (stretch === null || started?.stretch !== stretch) return 0;
  return steadyNow() - started.at;
}

export type StellaActivitySurface = "bare" | "glass";

export type StellaActivityPillProps = {
  id?: string;
  indicator?: InlineWorkingIndicatorMountProps;
  surface?: StellaActivitySurface;
  idleLabel?: string;
  popoverSide?: "top" | "bottom";
  popoverAlign?: "start" | "center" | "end";
  markSize?: number;
  pillHeight?: number;
  textSize?: number;
  showChevronWhenIdle?: boolean;
};

type TriggerInnerProps = {
  id: string;
  surface: StellaActivitySurface;
  canOpenOverview: boolean;
  menuOpen: boolean;
  ariaLabel: string;
  pillHeight: number;
  markSize: number;
  markState: WorkingIndicatorCharacterState | "idle";
  isReply: boolean;
  displayText: string;
  hasLabel: boolean;
  isIdleText: boolean;
  shimmerActive: boolean;
  showChevron: boolean;
  needsYouCount: number;
  popoverSide: "top" | "bottom";
  textSize: number;
  windowVisible: boolean;
  onPress: () => void;
};

function ActivityTriggerSurface({
  id,
  surface,
  canOpenOverview,
  menuOpen,
  ariaLabel,
  pillHeight,
  markSize,
  markState,
  isReply,
  displayText,
  hasLabel,
  isIdleText,
  shimmerActive,
  showChevron,
  needsYouCount,
  popoverSide,
  textSize,
  windowVisible,
  onPress,
}: TriggerInnerProps) {
  const tk = useTokens();
  const l = activityRowLook(tk);
  const glass = surface === "glass";
  const m = glass ? chromeGlass(tk).controls : null;
  const radius = pillHeight / 2;
  const labelLook = useMemo(() => look(textSize, 500, { lh: 1.3, em: -0.008 }), [textSize]);
  const badgeLook = useMemo(() => look(10.5, 600, { lh: 1 }), []);
  const chevronIcon = popoverSide === "bottom" ? CHEVRON_DOWN_ICON : CHEVRON_UP_ICON;
  const isCompactOrb = !hasLabel && !showChevron;

  return (
    <box shrink minW={0} maxW="100%">
      <row
        id={id}
        role={canOpenOverview ? "button" : "status"}
        label={ariaLabel}
        focusable={canOpenOverview}
        noWindowDrag
        h={pillHeight}
        minH={pillHeight}
        maxH={pillHeight}
        w={isCompactOrb ? pillHeight : undefined}
        minW={pillHeight}
        maxW="100%"
        pl={isCompactOrb ? 0 : hasLabel ? (isReply ? 8 : 11) : 7}
        pr={isCompactOrb ? 0 : hasLabel ? (showChevron ? 10 : 13) : 9}
        gap={isCompactOrb ? 0 : hasLabel ? 7 : 4}
        align="center"
        justify="center"
        shrink
        radius={radius}
        fx={m?.fx}
        fill={glass ? m?.fill : canOpenOverview && menuOpen ? l.open : undefined}
        border={m?.border}
        shadows={m?.shadows}
        hover={glass ? undefined : canOpenOverview ? (menuOpen ? l.open : l.hover) : undefined}
        hoverGroup={canOpenOverview}
        focusRing={canOpenOverview ? { width: 2, offset: 0, color: tk.c.ring, radius } : undefined}
        layout={glass ? 0.28 : undefined}
        motion={glass ? undefined : { dur: 0.14 }}
        onPress={canOpenOverview ? onPress : undefined}
      >
        {glass ? <GlassSheen radius={radius} /> : null}
        {isReply ? (
          <box w={markSize} h={markSize} center shrink={false}>
            <StellaCharacter
              size={markSize}
              state={markState}
              eyeColor={glass ? tk.c.surfaceBase : tk.c.background}
              paused={!windowVisible}
            />
          </box>
        ) : (
          <box w={16} h={16} center shrink={false}>
            <Icon
              icon={TASKS_LIST_ICON}
              size={15}
              color={menuOpen ? tk.c.textStrong : tk.c.textBase}
              hoverColor={tk.c.textStrong}
            />
          </box>
        )}
        {hasLabel ? (
          isIdleText ? (
            <text
              {...labelLook}
              color={menuOpen ? tk.c.textStrong : tk.c.textBase}
              hoverColor={tk.c.textStrong}
              nowrap
              truncate
              shrink
              minW={0}
            >
              {displayText}
            </text>
          ) : (
            <SwapText
              text={displayText}
              look={labelLook}
              active={shimmerActive}
              animateInitial={false}
              shimmerGroup={CHAT_ACTIVITY_SHIMMER_GROUP}
              shimmerPriority={100}
            />
          )
        ) : null}
        {showChevron ? (
          <box shrink={false} ml={hasLabel ? -1 : 0}>
            <Icon
              icon={withStroke(chevronIcon, 2)}
              size={12}
              color={menuOpen ? tk.c.textStrong : tk.c.textWeak}
            />
          </box>
        ) : null}
      </row>
      {needsYouCount > 0 ? (
        <box
          id={`${id}-needs-you-badge`}
          absolute={{ top: -5, right: -5 }}
          minW={18}
          h={18}
          px={4}
          radius={9}
          center
          fill={tk.c.primary}
          shadows={[{ spread: 1.5, color: tk.c.background }]}
          inert
        >
          <text {...badgeLook} color={tk.c.primaryForeground} nowrap>
            {needsYouCount > 99 ? "99+" : String(needsYouCount)}
          </text>
        </box>
      ) : null}
    </box>
  );
}

/**
 * The late Stop beside the activity pill (`useOverdueStop`: only once a reply has run past
 * OVERDUE_TURN_MS): a round control the pill's height, on the same glass, holding the stop square.
 */
function ActivityStopOrb({ surface, size, label, onPress }: { surface: StellaActivitySurface; size: number; label: string; onPress: () => void }) {
  const tk = useTokens();
  const l = activityRowLook(tk);
  const glass = surface === "glass";
  const m = glass ? chromeGlass(tk).controls : null;
  return (
    <box
      id="composer-activity-stop"
      role="button"
      label={label}
      title={label}
      focusable
      noWindowDrag
      cursor="pointer"
      w={size}
      h={size}
      center
      shrink={false}
      radius={size / 2}
      fx={m?.fx}
      fill={m?.fill}
      border={m?.border}
      shadows={m?.shadows}
      hover={glass ? undefined : l.hover}
      press={glass ? undefined : l.open}
      pressScale={0.92}
      hoverGroup
      focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius: size / 2 }}
      motion={{ dur: 0.14, bounce: 0 }}
      enter={glass ? { scale: 0.9, dur: 0.24, bounce: 0 } : { opacity: 0, scale: 0.9, dur: 0.3, bounce: 0 }}
      exit={glass ? { scale: 0.9, dur: 0.16, bounce: 0 } : { opacity: 0, scale: 0.9, dur: 0.18, bounce: 0 }}
      onPress={onPress}
    >
      {glass ? <GlassSheen radius={size / 2} /> : null}
      <icon
        svg={INDICATOR_STOP_ICON.body}
        name={INDICATOR_STOP_ICON.name}
        view={INDICATOR_STOP_ICON.view}
        size={Math.round(size * 0.3)}
        color={tk.c.textWeak}
        hoverColor={tk.c.textStrong}
      />
    </box>
  );
}

/**
 * Reusable persistent Stella mark & single-state activity control (bare or Liquid Glass bubble/pill).
 * Shows strictly one state at a time: reply state ("Thinking", tool label) OR background tasks
 * ("N tasks in progress") OR calm idle mark (with optional idle text like "Activity"). Never double. A reply that runs past
 * OVERDUE_TURN_MS gets the stop square beside the pill (the indicator's `onStop`).
 */
export const StellaActivityPill = memo(function StellaActivityPill({
  id = "composer-activity-row",
  indicator: indicatorProp,
  surface = "bare",
  idleLabel,
  popoverSide = "top",
  popoverAlign = "start",
  markSize = 22,
  pillHeight = 34,
  textSize = 13.5,
  showChevronWhenIdle = true,
}: StellaActivityPillProps) {
  const t = useT();
  const tPlural = useTPlural();
  const chat = useChatRuntime();
  const tasks = chat.conversation.tasks;
  const streaming = chat.conversation.streaming;
  const conversationId = useUiState().state.conversationId;
  const board = useActivityBoard(conversationId, tasks);
  const needsYouCount = board.board.needsYou.length;
  const windowVisible = useDocumentVisible();

  const derivedIndicator = useMemo(
    () =>
      indicatorProp ??
      buildInlineWorkingIndicatorProps({
        isStreaming: Boolean(streaming.isStreaming),
        isToolActive: Boolean(streaming.isToolActive),
        answerLanded: Boolean(streaming.answerLanded),
        activeToolName: streaming.activeToolName,
        activeToolCallId: streaming.activeToolCallId,
        runtimeStatusText: streaming.runtimeStatusText,
        heldStatusText: streaming.heldStatusText,
        isCompacting: Boolean(streaming.isCompacting),
      }),
    [
      indicatorProp,
      streaming.activeToolCallId,
      streaming.activeToolName,
      streaming.answerLanded,
      streaming.isCompacting,
      streaming.isStreaming,
      streaming.isToolActive,
      streaming.runtimeStatusText,
      streaming.heldStatusText,
    ],
  );

  const running = useMemo(() => deriveRunningActivityIndicatorEntries(tasks), [tasks]);
  const runningCount = running.length;
  const pausedCount = useMemo(() => countPausedActivityRows(tasks), [tasks]);
  const runningLabel =
    runningCount > 0 ? `${runningCount} ${runningCount === 1 ? "task" : "tasks"} running` : null;
  const tasksBusy = runningCount > 0 && runningLabel !== null;
  const hasTasksActivity = tasksBusy || pausedCount > 0;
  const tasksText = tasksBusy
    ? runningLabel!
    : pausedCount > 0
      ? tPlural("app.chat.activityPill.tasksPaused", pausedCount)
      : "";

  const replyActive = Boolean(derivedIndicator.active);
  const mode: "reply" | "tasks" | "idle" = replyActive ? "reply" : hasTasksActivity ? "tasks" : "idle";
  const canOpenOverview = mode !== "reply";

  const [menuOpen, setMenuOpen] = useState(false);
  const menuW = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).w, menuOpen);
  const menuMaxH = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).maxH, menuOpen);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
  }, []);

  useEffect(() => {
    if (!canOpenOverview && menuOpen) closeMenu();
  }, [canOpenOverview, closeMenu, menuOpen]);

  const onPress = useCallback(() => {
    if (!canOpenOverview) return;
    setMenuOpen((open) => !open);
  }, [canOpenOverview]);

  const [poseEpoch, setPoseEpoch] = useState(0);
  const animatePose = mode === "reply" && windowVisible;
  useEffect(() => {
    if (!animatePose) return;
    const timer = setInterval(() => setPoseEpoch((epoch) => epoch + 1), WORKING_INDICATOR_POSE_ROTATE_MS);
    return () => clearInterval(timer);
  }, [animatePose]);

  const previousPoseRef = useRef<WorkingIndicatorCharacterState | undefined>(undefined);
  const showingThinking = replyActive && !derivedIndicator.runningTool;
  const wasShowingThinkingRef = useRef(showingThinking);
  const [reasoningSeed, setReasoningSeed] = useState(newReasoningSeed);
  useEffect(() => {
    if (showingThinking && !wasShowingThinkingRef.current) setReasoningSeed(newReasoningSeed());
    wasShowingThinkingRef.current = showingThinking;
  }, [showingThinking]);

  const compacting = Boolean(derivedIndicator.compacting);
  const toolName = derivedIndicator.runningTool;
  const toolCallId = derivedIndicator.runningToolId;
  const waiting = replyActive && !toolName && !compacting ? derivedIndicator.waitingOn : undefined;
  const thinking = replyActive && !toolName && !compacting && !waiting;
  const stretchMs = useStretchElapsedMs(
    !replyActive ? null : toolName ? `tool:${toolCallId ?? toolName}` : thinking ? "thinking" : null,
  );
  const thinkingText = thinking ? getWorkingIndicatorThinkingText(stretchMs) : "";
  const longTool = replyActive && Boolean(toolName) && stretchMs >= WORKING_INDICATOR_LONG_TOOL_MS;

  const liveReplyDisplay = useMemo(() => {
    const seed = `${toolCallId ?? reasoningSeed}:${poseEpoch}`;
    const basePose = getWorkingIndicatorCharacterState({
      toolName,
      isReasoning: !toolName,
      seed,
      avoid: previousPoseRef.current,
    });
    const reasoning = basePose === "thinking";
    const characterState =
      reasoning && (thinkingText || compacting || waiting)
        ? pickWorkingIndicatorToolPose(seed, previousPoseRef.current)
        : basePose;
    const rawStatus = compacting
      ? WORKING_INDICATOR_COMPACTING_TEXT
      : waiting
        ? waiting
        : reasoning
        ? thinkingText || "Thinking"
        : longTool && toolName
          ? computeStillStatus(toolName)
          : getWorkingIndicatorDisplayStatus({ status: derivedIndicator.status ?? undefined, toolName, toolCallId });
    return {
      reasoning,
      status: rawStatus || "Thinking",
      characterState,
    };
  }, [compacting, derivedIndicator.status, longTool, poseEpoch, reasoningSeed, thinkingText, toolCallId, toolName, waiting]);

  previousPoseRef.current = liveReplyDisplay.characterState;
  const heldReply = useMinimumVisibleValue(
    liveReplyDisplay,
    liveReplyDisplay.reasoning ? 0 : (derivedIndicator.minimumVisibleMs ?? INLINE_WORKING_INDICATOR_MIN_VISIBLE_MS),
    (a, b) => a.status === b.status && a.characterState === b.characterState,
  );

  const isTasks = mode === "tasks";
  const isReply = mode === "reply";
  const idleText =
    idleLabel ??
    (needsYouCount > 0 ? `${needsYouCount} waiting` : "Tasks");
  const isIdleText = mode === "idle" && Boolean(idleText);
  const markState = isReply
    ? heldReply.characterState
    : isTasks && tasksBusy
      ? pickWorkingIndicatorToolPose(running[0]?.id ?? "stella")
      : "idle";
  const displayText = isReply ? heldReply.status : isTasks ? tasksText : idleText;
  const hasLabel = displayText.length > 0;
  const shimmerActive = isReply || (isTasks && tasksBusy);
  const showChevron = false;
  const ariaLabel = isReply
    ? displayText
    : tasksBusy
      ? t("app.chat.activityPill.openActivity", { label: runningLabel! })
      : pausedCount > 0
        ? t("app.chat.activityPill.openActivity", {
            label: tPlural("app.chat.activityPill.tasksPaused", pausedCount),
          })
        : board.itemCount > 0
          ? t("app.chat.activityPill.openActivity", {
              label: needsYouCount > 0 ? `${needsYouCount} need${needsYouCount === 1 ? "s" : ""} you` : `${board.itemCount} in play`,
            })
          : idleText;

  const triggerProps: TriggerInnerProps = {
    id,
    surface,
    canOpenOverview,
    menuOpen,
    ariaLabel,
    pillHeight,
    markSize,
    markState,
    isReply,
    displayText,
    hasLabel,
    isIdleText,
    shimmerActive,
    showChevron,
    needsYouCount,
    popoverSide,
    textSize,
    windowVisible,
    onPress,
  };

  const stop = isReply ? derivedIndicator.onStop : undefined;

  return (
    <>
      <row align="center" gap={6} shrink minW={0}>
        <ActivityTriggerSurface {...triggerProps} />
        {stop ? <ActivityStopOrb surface={surface} size={pillHeight} label={t("app.chat.composer.stop")} onPress={stop} /> : null}
      </row>

      <Panel
        id={`${id}-menu`}
        anchor={id}
        side={popoverSide}
        align={popoverAlign}
        open={canOpenOverview && menuOpen}
        onClose={closeMenu}
        modal
        replace
        gap={-pillHeight}
        w={menuW}
        maxH={menuMaxH}
        label={ariaLabel}
      >
        <col w="full" maxH={menuMaxH} shrink minH={0} clip={0}>
          <TextScope base={BODY_TEXT}>
            <ActivityScaleScope scale={ACTIVITY_SCALE.desktop}>
              <ActivityOverview onNavigate={closeMenu} />
            </ActivityScaleScope>
          </TextScope>
        </col>
      </Panel>
    </>
  );
});

/**
 * Above-composer row hosting `StellaActivityPill` on the left plus the 5-places glass pill on the right,
 * symmetrically inset 18px inside the composer pill shoulders.
 */
export const ComposerActivityRow = memo(function ComposerActivityRow({
  indicator,
  surface = "glass",
  align = "start",
  idleLabel,
  trailing,
}: {
  indicator: InlineWorkingIndicatorMountProps;
  surface?: "bare" | "glass";
  align?: "start" | "center";
  idleLabel?: string;
  trailing?: ReactNode;
}) {
  const narrow = useViewport((w) => w < COMPOSER_NARROW_W);
  const centered = align === "center" && !trailing;
  // Left inset aligns cleanly above the composer pill shoulder (past the outer circular + button + 10pt gap).
  const leftShoulderInset = COMPOSER_OUTER_ADD_SIZE + 10 + 18;
  const rightShoulderInset = 18;

  return (
    <row w="full" px={narrow ? 8 : COMPOSER_CAPPED_PAD_X} pb={6} justify="center">
      <row
        w="full"
        maxW={narrow ? undefined : COMPOSER_MAX_W}
        pl={centered ? 0 : leftShoulderInset}
        pr={centered ? 0 : rightShoulderInset}
        align="center"
        justify={centered ? "center" : trailing ? "between" : "start"}
        gap={12}
      >
        <StellaActivityPill
          id="composer-activity-row"
          indicator={indicator}
          surface={surface}
          idleLabel={idleLabel}
          popoverSide="top"
          popoverAlign={centered ? "center" : "start"}
          markSize={22}
          pillHeight={34}
          textSize={13}
          showChevronWhenIdle={false}
        />
        {trailing ? (
          <row align="center" shrink={false}>
            {trailing}
          </row>
        ) : null}
      </row>
    </row>
  );
});
