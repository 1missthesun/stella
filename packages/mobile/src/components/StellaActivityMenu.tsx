import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, LinearTransition, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { activityIndicatorMenuEntries } from "@stella/contracts/activity-indicator";
import type { ActivityIndicatorEntry } from "@stella/contracts/activity-indicator";
import { currentStepText, stepOutcomeShown, type PresentedBoardItem, type TaskStep } from "@stella/contracts/backend/activity";
import { AgentActivityRow } from "./AgentActivityRow";
import { Icon, type IconName } from "./Icon";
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

const STEP_ICON: Record<TaskStep["status"], IconName> = {
  done: "check-circle",
  in_progress: "circle-dot",
  pending: "circle",
  skipped: "circle",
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
              <Icon name={STEP_ICON[step.status]} size={13} color={running ? colors.accent : colors.textMuted} />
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

/** A chevron that turns as its checklist unfolds. */
function Chevron({ open, colors, styles }: { open: boolean; colors: Colors; styles: Styles }) {
  const turn = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    turn.value = withTiming(open ? 1 : 0, { duration: REVEAL_MS });
  }, [open, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 90}deg` }] }));
  return (
    <Animated.View style={[styles.trailing, style]}>
      <Icon name="chevron-right" size={13} color={colors.textMuted} />
    </Animated.View>
  );
}

/**
 * One row of the sheet: its title and one line (the step it's on, its outcome or its question).
 * With a checklist, a tap unfolds it and its arrow opens it in focus; otherwise a tap opens it.
 */
function SheetRow({
  title,
  line,
  icon,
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
  checklists: readonly { id: string; steps: readonly TaskStep[] }[];
  open: boolean;
  onToggle: () => void;
  onOpen?: () => void;
  styles: Styles;
  colors: Colors;
}) {
  const expandable = checklists.length > 0;
  const lineShown = Boolean(line) && !(open && line && inChecklists(line, checklists));
  const press = expandable ? onToggle : onOpen;
  return (
    <Animated.View layout={SLIDE}>
      <View style={styles.rowWrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={expandable ? { expanded: open } : undefined}
          disabled={!press}
          onPress={press}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <View style={styles.rowIcon}>{icon}</View>
          <Animated.View layout={SLIDE} style={styles.rowBody}>
            <Text style={styles.title} numberOfLines={1}>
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
          {expandable ? (
            open && onOpen ? (
              <View style={styles.trailing} />
            ) : (
              <Chevron open={open} colors={colors} styles={styles} />
            )
          ) : onOpen ? (
            <View style={styles.trailing}>
              <Icon name="arrow-right" size={13} color={colors.textMuted} />
            </View>
          ) : null}
        </Pressable>
        {expandable && open && onOpen ? (
          <Animated.View entering={REVEAL_IN} exiting={REVEAL_OUT} style={styles.openButton}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} hitSlop={10} onPress={onOpen} style={({ pressed }) => [styles.openHit, pressed && styles.pressed]}>
              <Icon name="arrow-right" size={14} color={colors.textMuted} />
            </Pressable>
          </Animated.View>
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
    ? (currentStepText(checklists[0]?.steps) ?? (checklists.length > 0 ? undefined : task?.statusText?.trim()) ?? item.shownNote)
    : item.shownNote;
  const canFocus = item.seq !== undefined || linked.length > 0;
  const icon = working ? (
    <Icon name="circle-dot" size={14} color={colors.textStrong} />
  ) : item.shownState === "done" ? (
    <Icon name="check-circle" size={14} color={colors.textBase} />
  ) : dot ? (
    <View style={styles.dot} />
  ) : null;
  return (
    <SheetRow
      title={item.title}
      line={line}
      icon={icon}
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
      icon={<Icon name="circle-dot" size={14} color={colors.textStrong} />}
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
                        <Chevron open={showOlder} colors={colors} styles={styles} />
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
      gap: 12,
      paddingVertical: 4,
    },
    section: {
      gap: 4,
    },
    sectionHead: {
      color: colors.textMuted,
      fontFamily: fonts.sans.semiBold,
      fontSize: 13,
      lineHeight: 18,
      marginBottom: 2,
    },
    rowWrap: {
      position: "relative",
    },
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 10,
      paddingVertical: 5,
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
      width: 7,
      height: 7,
      borderRadius: 3.5,
      backgroundColor: colors.accent,
    },
    rowBody: {
      flex: 1,
      minWidth: 0,
      gap: 1,
    },
    title: {
      color: colors.textStrong,
      fontFamily: fonts.sans.medium,
      fontSize: 16,
      lineHeight: 21,
      letterSpacing: -0.15,
    },
    meta: {
      color: colors.textMuted,
      fontFamily: fonts.sans.regular,
      fontSize: 13.5,
      lineHeight: 18,
    },
    trailing: {
      width: 16,
      height: 21,
      alignItems: "center",
      justifyContent: "center",
      opacity: 0.7,
    },
    openButton: {
      position: "absolute",
      right: 0,
      top: 5,
    },
    openHit: {
      width: 16,
      height: 21,
      alignItems: "center",
      justifyContent: "center",
    },
    detail: {
      gap: 10,
      paddingLeft: 26,
      paddingTop: 2,
      paddingBottom: 6,
    },
    steps: {
      gap: 5,
    },
    step: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 8,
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
      fontSize: 14.5,
      lineHeight: 19,
    },
    stepTextNow: {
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
