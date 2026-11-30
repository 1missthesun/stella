import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { activityIndicatorMenuEntries } from "@stella/contracts/activity-indicator";
import type { ActivityIndicatorEntry } from "@stella/contracts/activity-indicator";
import { currentStepText, stepOutcomeShown, type PresentedBoardItem, type TaskStep } from "@stella/contracts/backend/activity";
import { AgentActivityRow } from "./AgentActivityRow";
import { BoardStatusGlyph, type BoardGlyphKind } from "./BoardStatusGlyph";
import { Icon } from "./Icon";
import { Text } from "./Text";
import { TopSheet } from "./TopSheet";
import { TOP_BAR_BAR_HEIGHT } from "./AppBackdrop";
import type { Colors } from "../theme/colors";
import { useColors } from "../theme/theme-context";
import { fonts } from "../theme/fonts";
import { useActivityBoard, type MobileActivityBoard } from "../lib/use-activity-board";
import { requestReplyFocus } from "../lib/reply-focus-request";
import type { MobileTask } from "../types";

type Styles = ReturnType<typeof makeStyles>;

const REVEAL_MS = 240;
/** Rows and sections slide to make room as a checklist unfolds or folds. */
const SLIDE = LinearTransition.duration(REVEAL_MS);
const REVEAL_IN = FadeIn.duration(REVEAL_MS);
const REVEAL_OUT = FadeOut.duration(REVEAL_MS * 0.6);

const STEP_GLYPH: Record<TaskStep["status"], BoardGlyphKind> = {
  done: "done",
  in_progress: "working",
  pending: "pending",
  skipped: "skipped",
};

/** A task's checklist; a done step's outcome shows only when it adds to the step. */
function StepList({ steps, styles, colors }: { steps: readonly TaskStep[]; styles: Styles; colors: Colors }) {
  return (
    <View style={styles.steps}>
      {steps.map((step) => {
        const running = step.status === "in_progress";
        const quiet = step.status === "pending" || step.status === "skipped";
        const outcome = step.status === "done" ? stepOutcomeShown(step) : undefined;
        return (
          <View key={step.key} style={styles.step}>
            <View style={styles.stepIcon}>
              <BoardStatusGlyph
                kind={STEP_GLYPH[step.status]}
                size={running ? 13 : step.status === "done" ? 12.5 : 12}
                color={running ? colors.accent : colors.textMuted}
                opacity={quiet ? 0.38 : step.status === "done" ? 0.78 : 1}
              />
            </View>
            <View style={styles.stepBody}>
              <Text style={[styles.stepText, running && styles.stepTextNow, quiet && styles.quiet]} numberOfLines={2}>
                {running && step.activeForm ? step.activeForm : step.subject}
              </Text>
              {outcome ? (
                <Text style={styles.meta} numberOfLines={2}>
                  {outcome}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** Whether a line already shows in these checklists (a step, its running form or its outcome). */
const inChecklists = (line: string, lists: readonly { steps: readonly TaskStep[] }[]): boolean =>
  lists.some((list) => list.steps.some((step) => step.subject === line || step.activeForm === line || step.outcome === line));

/** A down chevron that turns up as what it unfolds opens. */
function Chevron({ open, size = 13, colors }: { open: boolean; size?: number; colors: Colors }) {
  const turn = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    turn.value = withTiming(open ? 1 : 0, { duration: REVEAL_MS });
  }, [open, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 180}deg` }] }));
  return (
    <Animated.View style={style}>
      <Icon name="chevron-down" size={size} color={colors.textMuted} weight="regular" />
    </Animated.View>
  );
}

/**
 * One row of the sheet: its title and one line (the step it's on, its outcome or its question).
 * A tap opens it in focus; a row with a checklist unfolds it from the chevron at its end.
 */
function SheetRow({
  title,
  line,
  icon,
  active = false,
  checklists,
  open,
  onToggle,
  onOpen,
  styles,
  colors,
}: {
  title: string;
  line?: string;
  icon: ReactNode;
  active?: boolean;
  checklists: readonly { id: string; steps: readonly TaskStep[] }[];
  open: boolean;
  onToggle: () => void;
  onOpen?: () => void;
  styles: Styles;
  colors: Colors;
}) {
  const expandable = checklists.length > 0;
  const lineShown = Boolean(line) && !(open && line && inChecklists(line, checklists));
  // With nowhere to open, a tap on the row unfolds its checklist like the chevron does.
  const press = onOpen ?? (expandable ? onToggle : undefined);
  return (
    <Animated.View layout={SLIDE}>
      <View style={styles.rowWrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={expandable && !onOpen ? { expanded: open } : undefined}
          disabled={!press}
          onPress={press}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <View style={styles.rowIcon}>{icon}</View>
          <Animated.View layout={SLIDE} style={styles.rowBody}>
            <Text style={[styles.title, !active && styles.titleQuiet]} numberOfLines={1}>
              {title}
            </Text>
            {lineShown ? (
              <Animated.View entering={REVEAL_IN} exiting={REVEAL_OUT}>
                <Text style={styles.meta} numberOfLines={1}>
                  {line}
                </Text>
              </Animated.View>
            ) : null}
          </Animated.View>
          {expandable ? <View style={styles.trailing} /> : null}
        </Pressable>
        {expandable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title} — ${open ? "collapse" : "expand"}`}
            accessibilityState={{ expanded: open }}
            hitSlop={12}
            onPress={onToggle}
            style={({ pressed }) => [styles.chevronButton, pressed && styles.pressed]}
          >
            <Chevron open={open} colors={colors} />
          </Pressable>
        ) : null}
      </View>
      {expandable && open ? (
        <Animated.View entering={REVEAL_IN} exiting={REVEAL_OUT} style={styles.detail}>
          {checklists.map((entry) => (
            <StepList key={entry.id} steps={entry.steps} styles={styles} colors={colors} />
          ))}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

function BoardRow({
  item,
  data,
  open,
  onToggle,
  onFocus,
  dot,
  styles,
  colors,
}: {
  item: PresentedBoardItem;
  data: MobileActivityBoard;
  open: boolean;
  onToggle: (id: string) => void;
  onFocus: (item: PresentedBoardItem) => void;
  dot?: boolean;
  styles: Styles;
  colors: Colors;
}) {
  const linked = item.tasks ?? [];
  const working = item.shownState === "working";
  const checklists = linked
    .map((id) => ({ id, steps: data.steps[id] }))
    .filter((entry): entry is { id: string; steps: readonly TaskStep[] } => Boolean(entry.steps?.length));
  const task = linked.length > 0 ? data.tasks.find((entry) => entry.id === linked[0]) : undefined;
  const line = working
    ? checklists.length > 0
      ? currentStepText(checklists[0]?.steps)
      : (task?.statusText?.trim() ?? item.shownNote)
    : item.shownNote;
  const canFocus = item.seq !== undefined || linked.length > 0;
  const active = working || Boolean(dot);
  const icon = working ? (
    <BoardStatusGlyph kind="working" size={14} color={colors.textStrong} />
  ) : item.shownState === "done" ? (
    <BoardStatusGlyph kind="done" size={14} color={colors.textMuted} opacity={0.8} />
  ) : dot ? (
    <View style={styles.dot} />
  ) : (
    <BoardStatusGlyph kind="parked" size={14} color={colors.textMuted} opacity={0.55} />
  );
  return (
    <SheetRow
      title={item.title}
      line={line}
      icon={icon}
      active={active}
      checklists={checklists}
      open={open}
      onToggle={() => onToggle(item.id)}
      onOpen={canFocus ? () => onFocus(item) : undefined}
      styles={styles}
      colors={colors}
    />
  );
}

function TaskLine({ task, steps, onPress, styles, colors }: { task: MobileTask; steps?: readonly TaskStep[]; onPress: () => void; styles: Styles; colors: Colors }) {
  const [open, setOpen] = useState(false);
  if (!steps?.length) return <AgentActivityRow title={task.title} lifecycleStatus="running" working roomy colors={colors} onPress={onPress} />;
  return (
    <SheetRow
      title={task.title}
      line={currentStepText(steps)}
      icon={<BoardStatusGlyph kind="working" size={14} color={colors.textStrong} />}
      active
      checklists={[{ id: task.id, steps }]}
      open={open}
      onToggle={() => setOpen((prev) => !prev)}
      onOpen={onPress}
      styles={styles}
      colors={colors}
    />
  );
}

export function StellaActivityMenu({
  visible,
  running,
  onClose,
}: {
  visible: boolean;
  running: readonly ActivityIndicatorEntry[];
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const entries = useMemo(() => activityIndicatorMenuEntries(running), [running]);
  const data = useActivityBoard();
  const [openItems, setOpenItems] = useState<ReadonlySet<string>>(() => new Set());
  const [showOlder, setShowOlder] = useState(false);
  const toggle = useCallback((id: string) => {
    setOpenItems((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const conversationId = data.conversationId;
  // An item opens on its task, where the work and its report are, else on the message it came up in.
  const focus = useCallback(
    (item: PresentedBoardItem) => {
      if (!conversationId) return;
      const task = item.tasks?.[0];
      requestReplyFocus({ conversationId, title: item.title, ...(task ? { threadId: task } : item.seq !== undefined ? { seq: item.seq } : {}) });
      onClose();
    },
    [conversationId, onClose],
  );
  const focusTask = useCallback(
    (task: MobileTask) => {
      if (!conversationId) return;
      requestReplyFocus({ conversationId, title: task.title, threadId: task.id });
      onClose();
    },
    [conversationId, onClose],
  );

  const { board } = data;
  const showBoard = data.itemCount > 0;
  const workingCount = board.working.length + data.unlinkedRunning.length;
  const parkedCount = board.parked.length + board.parkedOlder.length;
  // A section's label earns its line only beside another section; alone, the row icons say it.
  const sections = [board.needsYou.length > 0, workingCount > 0, parkedCount > 0, board.done.length > 0].filter(Boolean).length;
  const row = (item: PresentedBoardItem, dot = false) => (
    <BoardRow key={item.id} item={item} data={data} open={openItems.has(item.id)} onToggle={toggle} onFocus={focus} dot={dot} styles={styles} colors={colors} />
  );
  const head = (label: string) => (sections > 1 ? <Text style={styles.sectionHead}>{label}</Text> : null);

  return (
    <TopSheet visible={visible} onClose={onClose} contentSized glass>
      <View style={[styles.sheet, { paddingTop: insets.top + TOP_BAR_BAR_HEIGHT }]}>
        <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false}>
          {showBoard ? (
            <>
              {board.needsYou.length > 0 ? (
                <Animated.View layout={SLIDE} style={styles.section}>
                  {head("Needs you")}
                  {board.needsYou.map((item) => row(item, true))}
                </Animated.View>
              ) : null}
              {workingCount > 0 ? (
                <Animated.View layout={SLIDE} style={styles.section}>
                  {head("Working")}
                  {board.working.map((item) => row(item))}
                  {data.unlinkedRunning.map((task) => (
                    <TaskLine key={task.id} task={task} steps={data.steps[task.id]} onPress={() => focusTask(task)} styles={styles} colors={colors} />
                  ))}
                </Animated.View>
              ) : null}
              {parkedCount > 0 ? (
                <Animated.View layout={SLIDE} style={styles.section}>
                  {head("Parked")}
                  {board.parked.map((item) => row(item))}
                  {board.parkedOlder.length > 0 ? (
                    <Animated.View layout={SLIDE}>
                      <Pressable accessibilityRole="button" accessibilityState={{ expanded: showOlder }} onPress={() => setShowOlder((prev) => !prev)} style={({ pressed }) => [styles.fold, pressed && styles.pressed]}>
                        <Text style={styles.foldText}>{`Older · ${board.parkedOlder.length}`}</Text>
                        <Chevron open={showOlder} size={12} colors={colors} />
                      </Pressable>
                    </Animated.View>
                  ) : null}
                  {showOlder
                    ? board.parkedOlder.map((item) => (
                        <Animated.View key={item.id} entering={REVEAL_IN} exiting={REVEAL_OUT} layout={SLIDE}>
                          {row(item)}
                        </Animated.View>
                      ))
                    : null}
                </Animated.View>
              ) : null}
              {board.done.length > 0 ? (
                <Animated.View layout={SLIDE} style={styles.section}>
                  {head("Done")}
                  {board.done.map((item) => row(item))}
                </Animated.View>
              ) : null}
            </>
          ) : (
            entries.map((entry) => (
              <AgentActivityRow key={entry.id} title={entry.title} lifecycleStatus="running" working roomy colors={colors} />
            ))
          )}
        </ScrollView>
      </View>
    </TopSheet>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    sheet: {
      gap: 10,
      paddingBottom: 18,
      paddingHorizontal: 18,
    },
    list: {
      flexGrow: 0,
    },
    listContent: {
      gap: 14,
      paddingVertical: 4,
    },
    section: {
      gap: 3,
    },
    sectionHead: {
      color: colors.textMuted,
      fontFamily: fonts.sans.medium,
      fontSize: 12.5,
      lineHeight: 17,
      marginBottom: 3,
      opacity: 0.78,
    },
    rowWrap: {
      position: "relative",
    },
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 11,
      paddingVertical: 6,
    },
    pressed: {
      opacity: 0.72,
    },
    rowIcon: {
      width: 16,
      height: 21,
      alignItems: "center",
      justifyContent: "center",
    },
    dot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.accent,
    },
    rowBody: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    title: {
      color: colors.textStrong,
      fontFamily: fonts.sans.medium,
      fontSize: 15.5,
      lineHeight: 21,
      letterSpacing: -0.15,
    },
    titleQuiet: {
      color: colors.textBase,
      fontFamily: fonts.sans.regular,
    },
    meta: {
      color: colors.textMuted,
      fontFamily: fonts.sans.regular,
      fontSize: 13,
      lineHeight: 17.5,
    },
    trailing: {
      width: 22,
      height: 21,
    },
    chevronButton: {
      position: "absolute",
      right: 0,
      top: 6,
      width: 22,
      height: 21,
      alignItems: "center",
      justifyContent: "center",
      opacity: 0.55,
    },
    detail: {
      gap: 10,
      paddingLeft: 27,
      paddingTop: 2,
      paddingBottom: 6,
    },
    steps: {
      gap: 6,
    },
    step: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 9,
    },
    stepIcon: {
      width: 14,
      height: 19,
      alignItems: "center",
      justifyContent: "center",
    },
    stepBody: {
      flex: 1,
      minWidth: 0,
      gap: 1,
    },
    stepText: {
      color: colors.textBase,
      fontFamily: fonts.sans.regular,
      fontSize: 14,
      lineHeight: 19,
    },
    stepTextNow: {
      color: colors.textStrong,
      fontFamily: fonts.sans.medium,
    },
    quiet: {
      color: colors.textMuted,
    },
    fold: {
      alignSelf: "flex-start",
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingVertical: 4,
    },
    foldText: {
      color: colors.textMuted,
      fontFamily: fonts.sans.medium,
      fontSize: 13,
      lineHeight: 18,
    },
  });
