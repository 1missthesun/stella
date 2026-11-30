import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { activityIndicatorMenuEntries } from "@stella/contracts/activity-indicator";
import type { ActivityIndicatorEntry } from "@stella/contracts/activity-indicator";
import { stepsSummary, type PresentedBoardItem, type TaskStep } from "@stella/contracts/backend/activity";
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

const STEP_ICON: Record<TaskStep["status"], IconName> = {
  done: "check-circle",
  in_progress: "circle-dot",
  pending: "circle",
  skipped: "circle",
};

function StepList({ steps, styles, colors }: { steps: readonly TaskStep[]; styles: Styles; colors: Colors }) {
  return (
    <View style={styles.steps}>
      {steps.map((step) => {
        const running = step.status === "in_progress";
        const quiet = step.status === "pending" || step.status === "skipped";
        return (
          <View key={step.key} style={styles.step}>
            <View style={styles.stepIcon}>
              <Icon name={STEP_ICON[step.status]} size={13} color={running ? colors.accent : colors.textMuted} />
            </View>
            <View style={styles.stepBody}>
              <Text style={[styles.stepText, running && styles.stepTextNow, quiet && styles.quiet]} numberOfLines={2}>
                {running && step.activeForm ? step.activeForm : step.subject}
              </Text>
              {step.outcome ? (
                <Text style={styles.meta} numberOfLines={2}>
                  {step.outcome}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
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
  onFocus: (item: PresentedBoardItem, threadId?: string) => void;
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
  const line = working ? (stepsSummary(checklists[0]?.steps) ?? task?.statusText?.trim() ?? item.shownNote) : item.shownNote;
  const canFocus = item.seq !== undefined || linked.length > 0;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={item.title}
        accessibilityState={{ expanded: open }}
        onPress={() => onToggle(item.id)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.rowIcon}>
          {working ? (
            <Icon name="circle-dot" size={14} color={colors.textStrong} />
          ) : item.shownState === "done" ? (
            <Icon name="check-circle" size={14} color={colors.textBase} />
          ) : dot ? (
            <View style={styles.dot} />
          ) : null}
        </View>
        <View style={styles.rowBody}>
          <Text style={styles.title} numberOfLines={1}>
            {item.title}
          </Text>
          {line ? (
            <Text style={styles.meta} numberOfLines={open ? 4 : 1}>
              {line}
            </Text>
          ) : null}
        </View>
        <Icon name={open ? "chevron-down" : "chevron-right"} size={13} color={colors.textMuted} style={styles.chevron} />
      </Pressable>
      {open ? (
        <View style={styles.detail}>
          {working && item.shownNote && line !== item.shownNote ? (
            <Text style={styles.meta} numberOfLines={4}>
              {item.shownNote}
            </Text>
          ) : null}
          {checklists.map((entry) => (
            <StepList key={entry.id} steps={entry.steps} styles={styles} colors={colors} />
          ))}
          {canFocus ? (
            <Pressable accessibilityRole="button" onPress={() => onFocus(item)} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
              <Icon name={item.seq !== undefined ? "reply" : "message-square"} size={13} color={colors.accent} />
              <Text style={styles.actionText}>{item.seq !== undefined ? `Open message #${item.seq}` : "Open task"}</Text>
            </Pressable>
          ) : null}
          {item.seq !== undefined && linked.length > 0 ? (
            <Pressable accessibilityRole="button" onPress={() => onFocus(item, linked[0])} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
              <Icon name="message-square" size={13} color={colors.accent} />
              <Text style={styles.actionText}>Open task</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function TaskLine({ task, steps, onPress, styles, colors }: { task: MobileTask; steps?: readonly TaskStep[]; onPress: () => void; styles: Styles; colors: Colors }) {
  const [open, setOpen] = useState(false);
  const line = stepsSummary(steps);
  if (!steps?.length) return <AgentActivityRow title={task.title} lifecycleStatus="running" working roomy colors={colors} onPress={onPress} />;
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={task.title} onPress={() => setOpen((prev) => !prev)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
        <View style={styles.rowIcon}>
          <Icon name="circle-dot" size={14} color={colors.textStrong} />
        </View>
        <View style={styles.rowBody}>
          <Text style={styles.title} numberOfLines={1}>
            {task.title}
          </Text>
          {line ? (
            <Text style={styles.meta} numberOfLines={1}>
              {line}
            </Text>
          ) : null}
        </View>
        <Icon name={open ? "chevron-down" : "chevron-right"} size={13} color={colors.textMuted} style={styles.chevron} />
      </Pressable>
      {open ? (
        <View style={styles.detail}>
          <StepList steps={steps} styles={styles} colors={colors} />
          <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
            <Icon name="message-square" size={13} color={colors.accent} />
            <Text style={styles.actionText}>Open task</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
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
  const focus = useCallback(
    (item: PresentedBoardItem, threadId?: string) => {
      if (!conversationId) return;
      const seq = threadId ? undefined : item.seq;
      const task = threadId ?? item.tasks?.[0];
      requestReplyFocus({ conversationId, title: item.title, ...(seq !== undefined ? { seq } : {}), ...(task ? { threadId: task } : {}) });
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
  const total = workingCount + board.needsYou.length + parkedCount + board.done.length;
  const solo = total <= 1;
  const counts = [
    workingCount > 0 ? `${workingCount} working` : "",
    board.needsYou.length > 0 ? `${board.needsYou.length} need${board.needsYou.length === 1 ? "s" : ""} you` : "",
    workingCount + board.needsYou.length === 0 && parkedCount > 0 ? `${parkedCount} parked` : "",
    workingCount + board.needsYou.length + parkedCount === 0 && board.done.length > 0 ? `${board.done.length} done` : "",
  ].filter(Boolean);
  const row = (item: PresentedBoardItem, dot = false) => (
    <BoardRow key={item.id} item={item} data={data} open={openItems.has(item.id)} onToggle={toggle} onFocus={focus} dot={dot} styles={styles} colors={colors} />
  );
  const head = (label: string) => (solo ? null : <Text style={styles.sectionHead}>{label}</Text>);

  return (
    <TopSheet visible={visible} onClose={onClose} contentSized glass>
      <View style={[styles.sheet, { paddingTop: insets.top + TOP_BAR_BAR_HEIGHT }]}>
        <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false}>
          {showBoard ? (
            <>
              {!solo && counts.length > 0 ? <Text style={styles.header}>{counts.join(" · ")}</Text> : null}
              {board.needsYou.length > 0 ? (
                <View style={styles.section}>
                  {head("Needs you")}
                  {board.needsYou.map((item) => row(item, true))}
                </View>
              ) : null}
              {workingCount > 0 ? (
                <View style={styles.section}>
                  {head("Working now")}
                  {board.working.map((item) => row(item))}
                  {data.unlinkedRunning.map((task) => (
                    <TaskLine key={task.id} task={task} steps={data.steps[task.id]} onPress={() => focusTask(task)} styles={styles} colors={colors} />
                  ))}
                </View>
              ) : null}
              {parkedCount > 0 ? (
                <View style={styles.section}>
                  {head("Discussed · parked")}
                  {board.parked.map((item) => row(item))}
                  {board.parkedOlder.length > 0 ? (
                    <Pressable accessibilityRole="button" onPress={() => setShowOlder((prev) => !prev)} style={({ pressed }) => [styles.fold, pressed && styles.pressed]}>
                      <Text style={styles.foldText}>{`Older · ${board.parkedOlder.length}`}</Text>
                      <Icon name={showOlder ? "chevron-down" : "chevron-right"} size={12} color={colors.textMuted} />
                    </Pressable>
                  ) : null}
                  {showOlder ? board.parkedOlder.map((item) => row(item)) : null}
                </View>
              ) : null}
              {board.done.length > 0 ? (
                <View style={styles.section}>
                  {head("Done")}
                  {board.done.map((item) => row(item))}
                </View>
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
    header: {
      color: colors.textStrong,
      fontFamily: fonts.sans.semiBold,
      fontSize: 15,
      lineHeight: 20,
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
    row: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 10,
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
    chevron: {
      marginTop: 4,
      opacity: 0.7,
    },
    detail: {
      gap: 10,
      paddingLeft: 26,
      paddingBottom: 6,
    },
    steps: {
      gap: 6,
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
    action: {
      alignSelf: "flex-start",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingVertical: 4,
    },
    actionText: {
      color: colors.accent,
      fontFamily: fonts.sans.medium,
      fontSize: 14.5,
      lineHeight: 19,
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
