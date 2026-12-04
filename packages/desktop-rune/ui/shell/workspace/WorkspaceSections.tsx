import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { useT, useTPlural } from "@/shared/i18n";
import { useUiState } from "@/context/ui-state";
import { useConversationSchedules, type ScheduleEntry } from "@/global/schedule/use-conversation-schedules";
import { formatNextRun } from "@stella/contracts/schedule-format";
import { isEventIdle } from "@stella/contracts/schedule-triggers";
import { toolCallMinutes } from "@stella/contracts/long-tool-call";
import { matchesQuery } from "@/features/workspace-display/display-search-store";
import { sectionCollapseStore, useSectionCollapsed } from "@/shell/section-collapse-store";
import { activityExpansionStore, loadActivityExpansion } from "@/shell/activity-expansion-store";
import {
  activityRowKey,
  compareActivityRowsByLifecycleStart,
  deriveTopLevelActivityTasks,
  flattenActivityTasks,
  getActivityRowCompletedAtMs,
  getActivityRowPause,
  isActivityRowWorking,
  getActivityRowSearchText,
  getActivityRowStatus,
  groupActivityTasks,
  getTaskAgentUpdates,
  summarizeCompactActivity,
  type ActivityRow,
  type TaskItem,
} from "@/features/chat/lib/event-transforms";
import { deriveConversationFiles, type ConversationFileEntry } from "@/features/workspace-display/derive-conversation-files";
import { agentFilesSignature, deriveAgentFilesMap, mergeAgentFileEvents } from "@/features/workspace-display/agent-files";
import { openConversationFocus } from "@/features/chat/services/conversation-focus-store";
import { useOpenConversationFile } from "@/features/cloud/use-cloud-drive-open";
import { usePendingCloudBrowserInteractions } from "@/features/cloud/use-cloud-browser-interactions";
import { sidebarSections } from "@/features/workspace-display/sidebar-sections";
import { displayTabKindForPayload } from "@/features/workspace-display/payload-kind";
import { basenameOf } from "@/features/workspace-display/path-to-viewer";
import { ScheduleDetailsDialog } from "@/global/schedule/ScheduleDetailsDialog";
import type { ScheduleToolAffectedRef } from "@stella/contracts/scheduling";
import type { CloudBrowserInteractionSummary } from "@stella/contracts/cloud-browser";
import { useWindowFocus } from "@/shared/hooks/use-window-focus";
import { ACTIVITY_INDICATOR_MENU_MAX_ROWS } from "@stella/contracts/activity-indicator";
import { agentPauseKey, agentPauseLabel, type AgentPause } from "@stella/contracts/agent-pause";
import { DisplayTabIcon } from "../../features/workspace-display/icons";
import { EmptyState, Icon, Icons } from "../../kit";
import { look, mixOklch, useTokens } from "../../theme";
import { ActivityTaskLabel, AgentAssistantUpdates, CompactChildState, TaskStatusIcon, stripLook, useActivityScale, useActivityText } from "./activity-rows";
import { currentStepText, plainLine, settleFinishedSteps, type PresentedBoardItem, type TaskStep } from "@stella/contracts/backend/activity";
import { useChatMessages } from "@/context/use-chat-messages";
import { BoardFold, BoardItemRow, BoardSectionHead, OpenAction, Reveal, StepChecklist, focusTargetFor, scheduleWallDeadline, useActivityBoard, useRowControls, type BoardChecklistEntry, type BoardFocusTarget } from "./ActivityBoard";
import { dismissFromBoard, hiddenTaskIds, useBoardDismissals } from "./board-dismissals";
import { InboxEmailRows, InboxNeedsYouHead, useInboxEmailItems } from "./InboxEmailRows";

const EMPTY_CHECKLISTS: readonly BoardChecklistEntry[] = [];
const EMPTY_BOARD_ITEMS: readonly PresentedBoardItem[] = [];
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_SEARCHABLE_FILES: ReadonlyArray<{ entry: ConversationFileEntry; searchText: string }> = [];

const sameOptionalArray = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const sameShallowObject = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i += 1) {
    const k = ak[i]!;
    if (!Object.is(ao[k], bo[k])) return false;
  }
  return true;
};

/** Lossless equality across every field of TaskItem so unchanged rows keep their exact object identity. */
const sameTaskItem = (a: TaskItem, b: TaskItem): boolean =>
  a === b ||
  (a.id === b.id &&
    a.description === b.description &&
    a.agentType === b.agentType &&
    a.source === b.source &&
    a.status === b.status &&
    a.attemptGeneration === b.attemptGeneration &&
    a.runId === b.runId &&
    a.anchorTurnId === b.anchorTurnId &&
    a.parentAgentId === b.parentAgentId &&
    a.statusText === b.statusText &&
    a.reasoningText === b.reasoningText &&
    a.startedAtMs === b.startedAtMs &&
    a.completedAtMs === b.completedAtMs &&
    a.lastUpdatedAtMs === b.lastUpdatedAtMs &&
    a.outputPreview === b.outputPreview &&
    a.assistantMessagesUpdatedAtMs === b.assistantMessagesUpdatedAtMs &&
    a.assistantMessagesUpdatedSequence === b.assistantMessagesUpdatedSequence &&
    a.waitingFor === b.waitingFor &&
    a.waitingForHelpers === b.waitingForHelpers &&
    a.helpersWorking === b.helpersWorking &&
    sameOptionalArray(a.assistantMessages, b.assistantMessages) &&
    sameShallowObject(a.paused, b.paused) &&
    sameShallowObject(a.longCall, b.longCall) &&
    sameShallowObject(a.modelConfigSnapshot, b.modelConfigSnapshot));

/** Reconciles `buildActivityTasks` output so unchanged tasks retain their previous reference. */
function useStableTasks(rawTasks: readonly TaskItem[]): readonly TaskItem[] {
  const prevRef = useRef<{ list: readonly TaskItem[]; byId: Map<string, TaskItem> }>({
    list: [],
    byId: new Map(),
  });
  return useMemo(() => {
    const prev = prevRef.current;
    if (prev.list === rawTasks) return rawTasks;
    let allSame = prev.list.length === rawTasks.length;
    const nextList = new Array<TaskItem>(rawTasks.length);
    const nextById = new Map<string, TaskItem>();
    for (let i = 0; i < rawTasks.length; i += 1) {
      const incoming = rawTasks[i]!;
      const existing = prev.byId.get(incoming.id);
      const chosen = existing && sameTaskItem(existing, incoming) ? existing : incoming;
      nextList[i] = chosen;
      nextById.set(chosen.id, chosen);
      if (allSame && prev.list[i] !== chosen) allSame = false;
    }
    if (allSame) return prev.list;
    prevRef.current = { list: nextList, byId: nextById };
    return nextList;
  }, [rawTasks]);
}

const sameChecklists = (a: readonly BoardChecklistEntry[], b: readonly BoardChecklistEntry[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.id !== b[i]!.id || a[i]!.steps !== b[i]!.steps) return false;
  }
  return true;
};

/** Only grouped or taskless board items with a message sequence need chat messages to resolve focusTargetFor. */
const BoardItemRowWithMessages = memo(function BoardItemRowWithMessages({
  item,
  conversationId,
  primaryTask,
  resolvedChecklists,
  expanded,
  onToggle,
  onDismiss,
  dot,
  taskLine,
  onNavigate,
}: {
  item: PresentedBoardItem;
  conversationId: string;
  primaryTask?: TaskItem;
  resolvedChecklists: readonly BoardChecklistEntry[];
  expanded: boolean;
  onToggle: (id: string, next: boolean) => void;
  onDismiss?: (item: PresentedBoardItem) => void;
  dot: boolean;
  taskLine: boolean;
  onNavigate?: () => void;
}) {
  const messages = useChatMessages();
  const prevTargetRef = useRef<BoardFocusTarget | null>(null);
  const rawTarget = focusTargetFor(item, messages) ?? null;
  const target =
    prevTargetRef.current &&
    rawTarget &&
    prevTargetRef.current.kind === rawTarget.kind &&
    (rawTarget.kind === "message"
      ? prevTargetRef.current.kind === "message" && prevTargetRef.current.id === rawTarget.id
      : prevTargetRef.current.kind === "agent" && prevTargetRef.current.threadId === rawTarget.threadId)
      ? prevTargetRef.current
      : rawTarget;
  prevTargetRef.current = target;
  return (
    <BoardItemRow
      item={item}
      conversationId={conversationId}
      primaryTask={primaryTask}
      resolvedChecklists={resolvedChecklists}
      resolvedTarget={target}
      expanded={expanded}
      onToggle={onToggle}
      onDismiss={onDismiss}
      dot={dot}
      taskLine={taskLine}
      onNavigate={onNavigate}
    />
  );
});

const SECTION_CAPS = {
  strip: { activity: 8, files: 5, schedule: 4 },
  overview: { activity: ACTIVITY_INDICATOR_MENU_MAX_ROWS, files: 6, schedule: 6 },
} as const;
const SEARCH_CAPS = { activity: 40, files: 40, schedule: 30 };
const QUICK_SEARCH_CAPS = { activity: 8, files: 8, schedule: 4 };
const EMPTY_FILES: ReadonlyArray<ConversationFileEntry> = [];
const EMPTY_UPDATES: ReadonlyArray<string> = [];
const AGENT_UPDATE_CAP = 1;
const TERMINAL_ROW_AUTOHIDE_MS = 30 * 60 * 1000;
const FILE_CHIP_PREVIEW = 2;
const ROW_ENTER = { opacity: 0, dur: 0.32 } as const;
const ROW_EXIT = { opacity: 0, dur: 0.14 } as const;
/** Between the batches of a long list mounting after its first screenful (`firstFill`). */
const REST_BATCH_MS = 50;

function WorkspaceSection({ title, sectionId, hideHeader = false, children }: { title: string; sectionId: string; hideHeader?: boolean; children?: ReactNode }) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const collapsed = useSectionCollapsed(sectionId);
  const sectionCollapsed = hideHeader ? false : collapsed;
  return (
    <col shrink={false} pt={s.pad.top - 2} px={s.pad.x - 2} pb={s.pad.bottom - 2} layout={0.18}>
      {!hideHeader ? (
        <row minH={18} mb={6} align="center">
          <box role="button" focusable label={title} expanded={!sectionCollapsed} grow={1} minW={0} py={s.rowPy - 3} px={s.rowPx} mx={-s.rowPx} radius={s.radius - 2} hoverFill={l.hover} motion={{ dur: 0.12 }} onPress={() => sectionCollapseStore.toggle(sectionId)}>
            <text {...look(s.title, 500, { em: 0 })} color={t.c.textStrong}>
              {title}
            </text>
          </box>
        </row>
      ) : null}
      <Reveal open={!sectionCollapsed}>
        <col gap={6} minW={0}>
          {children}
        </col>
      </Reveal>
    </col>
  );
}

const taskSourceLabel = (task: TaskItem): string | undefined => (task.source === "claude-native" ? "Claude · read-only" : undefined);

const FileRow = memo(function FileRow({ file, onOpen }: { file: ConversationFileEntry; onOpen: (file: ConversationFileEntry) => void }) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const rowText = useActivityText().row;
  return (
    <row role="button" focusable label={basenameOf(file.path)} title={file.path} align="center" gap={s.rowGap - 2} minW={0} py={s.rowPy - 2} px={s.rowPx} mx={-s.rowPx} my={-1} radius={s.radius - 2} hoverFill={l.hover} focusFill={l.hover} motion={{ dur: 0.12 }} onPress={() => onOpen(file)} hoverGroup>
      <DisplayTabIcon kind={displayTabKindForPayload(file.payload)} size={s.icon + 1} />
      <text {...rowText} features="'tnum' 1" color={t.c.textBase} hoverColor={t.c.textStrong} grow={1} minW={0} nowrap truncate>
        {basenameOf(file.path)}
      </text>
    </row>
  );
});

const TaskRow = memo(function TaskRow({
  task,
  statusOverride,
  expanded,
  onToggle,
  onSelect,
  files,
  onOpenFile,
  metaText,
  childContent,
  compactChildren,
  compactFailurePriority = false,
  isTopLevel,
  steps,
  nestedListProps,
}: {
  task: TaskItem;
  statusOverride?: TaskItem["status"];
  expanded: boolean;
  onToggle: (taskId: string, nextExpanded: boolean) => void;
  onSelect: (task: TaskItem) => void;
  files: ReadonlyArray<ConversationFileEntry>;
  onOpenFile: (entry: ConversationFileEntry) => void;
  metaText?: string;
  childContent?: ReactNode;
  compactChildren?: readonly ActivityRow[];
  compactFailurePriority?: boolean;
  isTopLevel: boolean;
  /** The task's step checklist, when it keeps one. */
  steps?: readonly TaskStep[];
  nestedListProps?: {
    isTaskExpanded: (task: TaskItem) => boolean;
    isCompactTaskExpanded: (task: TaskItem) => boolean;
    agentFiles: ReadonlyMap<string, ConversationFileEntry[]>;
    allSteps?: Readonly<Record<string, readonly TaskStep[]>>;
  };
}) {
  const effectiveTask = useMemo(
    () => (statusOverride && statusOverride !== task.status ? { ...task, status: statusOverride } : task),
    [statusOverride, task],
  );
  const tPlural = useTPlural();
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  // The detail under a row starts where its title does.
  const indent = s.iconBox + s.rowGap - 3;
  const windowFocused = useWindowFocus();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const label = effectiveTask.description.trim();
  const sourceLabel = taskSourceLabel(effectiveTask);
  const hasSubagents = Boolean(compactChildren);
  const paused = effectiveTask.status === "running" && Boolean(effectiveTask.paused);
  const waiting = !paused && Boolean(effectiveTask.waitingFor);
  const agentUpdates = !hasSubagents && effectiveTask.status === "running" ? getTaskAgentUpdates(effectiveTask) : EMPTY_UPDATES;
  const [filesExpanded, setFilesExpanded] = useState(false);
  const hasAgentUpdates = agentUpdates.length > 0;
  const parentDetail = compactChildren
    ? effectiveTask.status === "running"
      ? effectiveTask.statusText?.trim() && effectiveTask.statusText.trim() !== effectiveTask.description.trim()
        ? effectiveTask.statusText.trim()
        : undefined
      : effectiveTask.outputPreview?.trim() || undefined
    : undefined;
  const hasFiles = files.length > 0;
  const previewFiles = files.slice(0, FILE_CHIP_PREVIEW);
  const extraFiles = files.slice(FILE_CHIP_PREVIEW);
  const compactTasks = useMemo(() => (compactChildren ? flattenActivityTasks(compactChildren) : undefined), [compactChildren]);
  const compactSummary = useMemo(() => (compactTasks ? summarizeCompactActivity(compactTasks) : undefined), [compactTasks]);
  const compactMotionActive = windowFocused && effectiveTask.status === "running" && (compactSummary?.runningCount ?? 0) > 0;
  const hasSteps = Boolean(steps && steps.length > 0) && !compactChildren;
  const hasNestedChildren = Boolean(childContent) || Boolean(compactChildren && compactChildren.length > 0 && nestedListProps);
  const hasDetail = hasNestedChildren || Boolean(parentDetail) || hasAgentUpdates || hasFiles || hasSteps;
  const detailOpen = expanded && hasDetail;
  // Folded, one line under its title: the step it's on, else the newest thing it said; open, the
  // detail shows it instead.
  const foldedLine =
    effectiveTask.status !== "running"
      ? undefined
      : hasSteps
        ? currentStepText(steps)
        : hasAgentUpdates
          ? plainLine(agentUpdates[agentUpdates.length - 1]!) || undefined
          : undefined;
  const toggleText = text.label;
  const title =
    paused && effectiveTask.paused ? `${label} — ${agentPauseLabel(effectiveTask.paused)}` : waiting && effectiveTask.statusText ? `${label} — ${effectiveTask.statusText}` : effectiveTask.longCall && metaText ? `${label} — ${metaText}` : label;
  const dimCompact = effectiveTask.status === "completed" || effectiveTask.status === "canceled";
  // Lit by the pointer, or by focus only when it's visible (the keyboard's).
  const lit = hovered || focused;
  const keyboardFocus = useCallback((on: boolean, visible: boolean) => setFocused(on && visible), []);
  const toggle = useCallback(() => onToggle(effectiveTask.id, !expanded), [effectiveTask.id, expanded, onToggle]);
  const open = useCallback(() => onSelect(effectiveTask), [effectiveTask, onSelect]);
  const openLabel = effectiveTask.source === "claude-native" ? "Open Claude conversation" : "Open task";
  const titleLineH = Math.round(s.title * 1.4);
  const controls = useRowControls({
    title: label || "Activity",
    lit,
    expandable: hasDetail,
    expanded,
    onToggle: toggle,
    onFocus: keyboardFocus,
    top: Math.max(0, Math.round(s.rowPy - 1 + titleLineH / 2 - s.chevron / 2)),
  });
  const head = (
    <>
      <TaskStatusIcon status={effectiveTask.status} waiting={waiting} paused={paused} />
      <ActivityTaskLabel task={effectiveTask} text={label} isTopLevel={isTopLevel} color={lit ? t.c.textStrong : t.c.textBase} />
      {sourceLabel ? (
        // One-line text always shrinks with its row; the box holds its width so the title gives way.
        <box>
          <text {...look(s.meta, 500, { em: 0 })} color={t.c.textWeak} nowrap>
            {sourceLabel}
          </text>
        </box>
      ) : null}
    </>
  );
  return (
    <col minW={0} title={title} enter={animateEnter ? ROW_ENTER : undefined} exit={ROW_EXIT}>
      <row align="start" minW={0} mx={-s.rowPx} radius={s.radius - 2} fill={lit ? l.hover : undefined} motion={{ dur: 0.12 }} onHover={setHovered}>
        <row
          role="button"
          focusable
          label={label || "Activity"}
          expanded={hasDetail ? expanded : undefined}
          grow={1}
          minW={0}
          py={s.rowPy - 1}
          pl={s.rowPx}
          pr={controls.room}
          radius={s.radius - 2}
          focusRing={{ width: 0, color: "transparent" }}
          onFocus={keyboardFocus}
          // With detail, the row unfolds it in place; without, it opens the task.
          onPress={hasDetail ? toggle : open}
        >
          {compactSummary ? (
            <col grow={1} gap={5} minW={0}>
              <row align="center" gap={s.rowGap - 2} minW={0}>
                {head}
              </row>
              <CompactChildState
                summary={compactSummary}
                prioritizeFailure={compactFailurePriority && !expanded}
                startedAtMs={effectiveTask.startedAtMs}
                running={effectiveTask.status === "running"}
                pulse={compactMotionActive}
                dim={dimCompact}
              />
            </col>
          ) : (
            <col grow={1} gap={1} minW={0}>
              <row align="center" gap={s.rowGap - 2} minW={0}>
                {head}
                {metaText ? (
                  <box>
                    <text {...text.meta} color={t.c.textWeak} nowrap>
                      {metaText}
                    </text>
                  </box>
                ) : null}
              </row>
              {foldedLine ? (
                <Reveal open={!detailOpen}>
                  <text {...text.meta} color={t.c.textWeak} pl={indent} nowrap truncate minW={0}>
                    {foldedLine}
                  </text>
                </Reveal>
              ) : null}
            </col>
          )}
        </row>
        {controls.node}
      </row>
      <Reveal open={detailOpen}>
        <col gap={4} pt={4} pl={indent} minW={0}>
          {parentDetail ? (
            <text {...text.meta} color={t.c.textWeak} maxLines={2} truncate>
              {parentDetail}
            </text>
          ) : null}
          {hasSteps && steps ? <StepChecklist steps={steps} /> : null}
          {(hasAgentUpdates && !hasSteps) || hasFiles ? (
            <col gap={4} minW={0}>
              {hasAgentUpdates && !hasSteps ? <AgentAssistantUpdates messages={agentUpdates} max={AGENT_UPDATE_CAP} /> : null}
              {hasFiles ? (
                <col gap={2}>
                  {previewFiles.map((file) => (
                    <FileRow key={file.path} file={file} onOpen={onOpenFile} />
                  ))}
                </col>
              ) : null}
              {extraFiles.length > 0 ? (
                <row role="button" focusable expanded={filesExpanded} py={s.rowPy - 2} px={s.rowPx} mx={-s.rowPx} my={-4} radius={s.radius - 2} hoverFill={l.hover} motion={{ dur: 0.12 }} onPress={() => setFilesExpanded((value) => !value)} hoverGroup>
                  <text {...toggleText} color={t.c.textWeak} hoverColor={t.c.textStrong} nowrap truncate>
                    {tPlural("shell.workspace.moreFiles", extraFiles.length)}
                  </text>
                </row>
              ) : null}
              {extraFiles.length > 0 ? (
                <Reveal open={filesExpanded}>
                  <col gap={2} mt={-4}>
                    {extraFiles.map((file) => (
                      <FileRow key={file.path} file={file} onOpen={onOpenFile} />
                    ))}
                  </col>
                </Reveal>
              ) : null}
            </col>
          ) : null}
          {childContent ? (
            <col ml={-indent}>{childContent}</col>
          ) : compactChildren && nestedListProps ? (
            <col ml={-indent}>
              <TasksList
                rows={compactChildren}
                isTaskExpanded={nestedListProps.isTaskExpanded}
                isCompactTaskExpanded={nestedListProps.isCompactTaskExpanded}
                onToggleTask={onToggle}
                onSelectTask={onSelect}
                agentFiles={nestedListProps.agentFiles}
                onOpenFile={onOpenFile}
                nested
                {...(nestedListProps.allSteps ? { steps: nestedListProps.allSteps } : {})}
              />
            </col>
          ) : null}
          <OpenAction label={openLabel} onPress={open} />
        </col>
      </Reveal>
    </col>
  );
});

const TasksList = memo(function TasksList({
  rows,
  isTaskExpanded,
  isCompactTaskExpanded,
  onToggleTask,
  onSelectTask,
  agentFiles,
  onOpenFile,
  nested = false,
  steps,
  animateEnter = true,
}: {
  rows: ReadonlyArray<ActivityRow>;
  isTaskExpanded: (task: TaskItem) => boolean;
  isCompactTaskExpanded: (task: TaskItem) => boolean;
  onToggleTask: (taskId: string, nextExpanded: boolean) => void;
  onSelectTask: (task: TaskItem) => void;
  agentFiles: ReadonlyMap<string, ConversationFileEntry[]>;
  onOpenFile: (entry: ConversationFileEntry) => void;
  nested?: boolean;
  steps?: Readonly<Record<string, readonly TaskStep[]>>;
  animateEnter?: boolean;
}) {
  const t = useT();
  const s = useActivityScale();
  const nestedListProps = useMemo(
    () => ({ isTaskExpanded, isCompactTaskExpanded, agentFiles, allSteps: steps }),
    [isTaskExpanded, isCompactTaskExpanded, agentFiles, steps],
  );
  return (
    <col role="list" gap={2} mt={nested ? 6 : 0} pl={nested ? s.iconBox + s.rowGap - 3 : 0} layout={0.32}>
      {rows.map((row) =>
        row.kind === "task" ? (
          <TaskRow
            key={activityRowKey(row)}
            task={row.task}
            expanded={isTaskExpanded(row.task)}
            onToggle={onToggleTask}
            onSelect={onSelectTask}
            files={agentFiles.get(row.task.id) ?? EMPTY_FILES}
            onOpenFile={onOpenFile}
            isTopLevel={!nested}
            animateEnter={animateEnter}
            {...(steps?.[row.task.id] ? { steps: steps[row.task.id] } : {})}
            metaText={
              row.task.waitingFor && !getActivityRowPause(row)
                ? t("app.chat.activityPill.statusWaiting")
                : row.task.longCall && !getActivityRowPause(row)
                  ? t("app.chat.activityPill.longCall", { minutes: toolCallMinutes(row.task.longCall) })
                  : undefined
            }
          />
        ) : (
          <TaskRow
            key={activityRowKey(row)}
            task={row.hierarchy.owner}
            statusOverride={row.hierarchy.status}
            expanded={isCompactTaskExpanded(row.hierarchy.owner)}
            onToggle={onToggleTask}
            onSelect={onSelectTask}
            files={agentFiles.get(row.hierarchy.owner.id) ?? EMPTY_FILES}
            onOpenFile={onOpenFile}
            isTopLevel={!nested}
            animateEnter={animateEnter}
            compactChildren={row.hierarchy.children}
            compactFailurePriority={row.hierarchy.owner.status === "running"}
            nestedListProps={nestedListProps}
          />
        ),
      )}
    </col>
  );
});

/** desktop-ui's `CloudBrowserNeedsYouList`: sign-ins a cloud browser waits on, each opening its takeover. */
const CloudBrowserNeedsYouList = memo(function CloudBrowserNeedsYouList({ interactions, onNavigate }: { interactions: readonly CloudBrowserInteractionSummary[]; onNavigate?: () => void }) {
  const t = useT();
  const tk = useTokens();
  const s = useActivityScale();
  const accent = (pct: number) => mixOklch(tk.c.accent, pct, "transparent");
  return (
    <col role="list" label={t("cloudBrowser.needsYou.title")} gap={5}>
      {interactions.map((interaction) => {
        const origin = interaction.displayOrigin;
        return (
          <row
            key={interaction.interactionId}
            role="button" focusable
            label={origin}
            align="center"
            gap={s.rowGap - 1}
            minW={0}
            py={s.rowPy + 1}
            px={s.rowPx + 2}
            radius={s.radius + 2}
            border={mixOklch(tk.c.accent, 12, tk.c.borderWeak)}
            hoverBorder={mixOklch(tk.c.accent, 24, tk.c.borderWeak)}
            fill={accent(5)}
            hoverFill={accent(9)}
            focusFill={accent(9)}
            onPress={() => {
              sidebarSections.openLocation("takeover", interaction.interactionId);
              onNavigate?.();
            }}
          >
            <box w={s.iconBox + 10} h={s.iconBox + 10} radius={s.radius} center fill={accent(10)} shrink={false}>
              <Icon icon={Icons.stella.Lock} size={s.icon} color={tk.c.textBase} />
            </box>
            <col grow={1} minW={0}>
              <text {...look(s.title - 1, 500)} color={tk.c.textStrong} nowrap truncate>
                {origin}
              </text>
              <text {...look(s.meta, 400)} color={tk.c.textWeak} nowrap truncate>
                {interaction.kind === "device_code" ? t("cloudBrowser.needsYou.deviceCode", { origin }) : t("cloudBrowser.needsYou.signIn", { origin })}
              </text>
            </col>
            <text {...look(s.meta, 500)} color={tk.c.textWeak} shrink={false}>
              {t("cloudBrowser.needsYou.open")}
            </text>
          </row>
        );
      })}
    </col>
  );
});

const scheduleEntryToAffectedRef = (entry: ScheduleEntry, conversationId: string): ScheduleToolAffectedRef => ({
  kind: entry.kind,
  id: entry.id,
  conversationId,
  name: entry.name,
  enabled: entry.enabled,
  nextRunAtMs: entry.nextRunAtMs,
});

/** desktop-ui's `WorkspaceSections`: what needs you, running and recent activity, matching files, and what's scheduled next. */
const BOARD_FADE = { top: { size: 16, linear: true }, bottom: { size: 32, linear: true } };

/** A Progress-popover section head that folds its rows: label, count and a chevron; Done keeps its Clear. */
/** The Progress popover's top line while no task runs, above a folded Done (or alone for a new user). */
export const NOTHING_IN_PROGRESS = "Nothing currently in progress";

const ProgressFoldHead = memo(function ProgressFoldHead({
  label,
  count,
  open,
  first,
  action,
  onToggle,
}: {
  label: string;
  count: number;
  /** Without it the section never folds: the head is just its label and count. */
  open?: boolean;
  first?: boolean;
  action?: { label: string; onPress: () => void };
  onToggle?: () => void;
}) {
  const tk = useTokens();
  const l = stripLook(tk);
  const s = useActivityScale();
  const text = useActivityText();
  const labelColor = mixOklch(tk.c.foreground, 44, "transparent");
  return (
    <row minH={Math.round(s.label * 1.45)} mt={first ? 0 : s.sectionMt} mb={s.sectionMb} align="center" gap={8}>
      {onToggle ? (
        <row role="button" focusable label={label} expanded={open ?? false} grow={1} minW={0} align="center" gap={4} py={1} px={2} ml={-2} my={-2} radius={s.radius - 3} hoverFill={l.hover} motion={{ dur: 0.12 }} hoverGroup onPress={onToggle}>
          <text {...text.label} color={labelColor} hoverColor={tk.c.textStrong} nowrap truncate>
            {label}
          </text>
          {count > 0 ? (
            <text {...text.label} color={tk.c.textWeak} nowrap>
              {String(count)}
            </text>
          ) : null}
          <box rotate={open ? Math.PI : 0} motion={{ dur: 0.24 }}>
            <Icon icon={Icons.stella.ChevronDown} size={s.label} strokeWidth={1.5} color={tk.c.textWeak} />
          </box>
        </row>
      ) : (
        <row role="heading" label={label} grow={1} minW={0} align="center" gap={4} py={1} px={2} ml={-2} my={-2}>
          <text {...text.label} color={labelColor} nowrap truncate>
            {label}
          </text>
          {count > 0 ? (
            <text {...text.label} color={tk.c.textWeak} nowrap>
              {String(count)}
            </text>
          ) : null}
        </row>
      )}
      {action ? (
        <box role="button" focusable label={action.label} px={6} py={1} mr={-6} my={-2} radius={s.radius - 3} hoverFill={l.hover} motion={{ dur: 0.12 }} hoverGroup shrink={false} onPress={action.onPress}>
          <text {...text.label} color={tk.c.textWeak} hoverColor={tk.c.textStrong} nowrap>
            {action.label}
          </text>
        </box>
      ) : null}
    </row>
  );
});

export const WorkspaceSections = memo(function WorkspaceSections({
  query = "",
  variant = "strip",
  searchMode = "complete",
  renderEmpty,
  onNavigate,
  focus,
  firstFill,
}: {
  query?: string;
  variant?: "strip" | "overview";
  searchMode?: "complete" | "quick";
  renderEmpty?: () => ReactNode;
  onNavigate?: () => void;
  /** Dock popovers: `inbox` shows only `Needs you` (with the connected Email page's `Needs you` items); `progress` only `Working` and `Done`. */
  focus?: "inbox" | "progress";
  /** Mount only the rows that fill this height at first, and the rest `restAfterMs` later. */
  firstFill?: { height: number; restAfterMs: number };
} = {}) {
  const inboxEmails = focus === "inbox";
  const emailItems = useInboxEmailItems();
  const t = useT();
  const tk = useTokens();
  const s = useActivityScale();
  const text = useActivityText();
  const scheduleRowText = text.row;
  const chat = useChatRuntime();
  const { state } = useUiState();

  const conversationId = state.conversationId;
  const activity = chat.conversation.activity;
  const allTasks = useStableTasks(chat.conversation.tasks);
  const tasksById = useMemo(() => {
    const map = new Map<string, TaskItem>();
    for (let i = 0; i < allTasks.length; i += 1) {
      const task = allTasks[i]!;
      map.set(task.id, task);
    }
    return map;
  }, [allTasks]);
  const filesFeed = chat.conversation.files;
  const pendingBrowserInteractions = usePendingCloudBrowserInteractions(focus !== "progress");
  const { hasOlder: activityHasOlder, isLoadingOlder: activityIsLoadingOlder, loadOlder: loadOlderActivity } = activity;
  const { hasOlder: filesHaveOlder, isLoadingOlder: filesAreLoadingOlder, loadOlder: loadOlderFiles } = filesFeed;
  const schedules = useConversationSchedules(focus === undefined ? conversationId : null);

  const normalizedQuery = query.trim().toLowerCase();
  const searching = normalizedQuery.length > 0;
  const quickSearch = searching && searchMode === "quick";
  const visibleBrowserInteractions = useMemo(
    () => pendingBrowserInteractions.filter((interaction) => !searching || `${interaction.displayTitle ?? ""} ${interaction.displayOrigin}`.toLowerCase().includes(normalizedQuery)),
    [normalizedQuery, pendingBrowserInteractions, searching],
  );
  const caps = searching ? (quickSearch ? QUICK_SEARCH_CAPS : SEARCH_CAPS) : SECTION_CAPS[variant];

  useEffect(() => {
    if (!searching || quickSearch) return;
    if (activityHasOlder && !activityIsLoadingOlder) loadOlderActivity();
  }, [searching, quickSearch, activityHasOlder, activityIsLoadingOlder, loadOlderActivity]);

  useEffect(() => {
    if (!searching || quickSearch) return;
    if (filesHaveOlder && !filesAreLoadingOlder) loadOlderFiles();
  }, [searching, quickSearch, filesHaveOlder, filesAreLoadingOlder, loadOlderFiles]);

  const [openScheduleEntry, setOpenScheduleEntry] = useState<ScheduleEntry | null>(null);
  const [storedExpansion, setStoredExpansion] = useState(() => loadActivityExpansion(conversationId));
  let expansion = storedExpansion;
  if (storedExpansion.conversationId !== conversationId) {
    expansion = loadActivityExpansion(conversationId);
    setStoredExpansion(expansion);
  }
  const { overrides: expandOverrides } = expansion;
  // Every row opens folded (its one line says what it's on); only the user unfolds one, and it stays
  // as they left it. Running and waiting tasks used to open unfolded, and stay so once done, which
  // spread long checklists down the menu.
  const isTaskExpanded = useCallback((task: TaskItem): boolean => expandOverrides.get(task.id) ?? false, [expandOverrides]);
  const toggleTask = useCallback((taskId: string, nextExpanded: boolean) => {
    setStoredExpansion((prev) => {
      const overrides = new Map(prev.overrides);
      overrides.set(taskId, nextExpanded);
      return { ...prev, overrides };
    });
  }, []);

  const tasksLoaded = chat.conversation.tasksLoaded;
  useEffect(() => {
    if (!expansion.conversationId || !tasksLoaded) return;
    activityExpansionStore.save(expansion.conversationId, {
      seenTaskIds: [],
      taskOverrides: Object.fromEntries(expansion.overrides),
    });
  }, [expansion, tasksLoaded]);

  const board = useActivityBoard(conversationId, chat.conversation.tasks);
  const showBoard = !searching && (board.itemCount > 0 || focus !== undefined);
  // Board items the user unfolded or folded; the rest follow their section's default.
  const [boardItemOverrides, setBoardItemOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const toggleBoardItem = useCallback((id: string, next: boolean) => {
    setBoardItemOverrides((prev) => new Map(prev).set(id, next));
  }, []);
  const [openFolds, setOpenFolds] = useState<{ older: boolean; earlier: boolean }>({ older: false, earlier: false });
  // Progress popover: Working is always open and Done starts folded.
  const [progressFolds, setProgressFolds] = useState<{ done: boolean }>({ done: false });
  const toggleOlderFold = useCallback(() => setOpenFolds((prev) => ({ ...prev, older: !prev.older })), []);
  const toggleEarlierFold = useCallback(() => setOpenFolds((prev) => ({ ...prev, earlier: !prev.earlier })), []);
  const toggleDoneFold = useCallback(() => setProgressFolds((prev) => ({ ...prev, done: !prev.done })), []);

  const dismissals = useBoardDismissals();
  // Task rows the user cleared off the board on this computer.
  const hiddenTasks = useMemo(() => (conversationId ? hiddenTaskIds(conversationId) : EMPTY_STRING_SET), [conversationId, dismissals]);
  const groupedRows = useMemo(() => {
    if (!needActivity) return [] as ActivityRow[];
    const rows = groupActivityTasks(deriveTopLevelActivityTasks(allTasks)).filter(
      (row) => !hiddenTasks.has(row.kind === "task" ? row.task.id : row.hierarchy.owner.id),
    );
    // A task a shown topic links to is that topic's row; its own row would repeat it.
    if (!showBoard || board.linkedTaskIds.size === 0) return rows;
    return rows.filter((row) => !board.linkedTaskIds.has(row.kind === "task" ? row.task.id : row.hierarchy.owner.id));
  }, [allTasks, board.linkedTaskIds, showBoard, hiddenTasks]);

  const matchingActivityKeys = useMemo(() => {
    if (!searching) return null;
    const keys = new Set<string>();
    for (const row of groupedRows) if (getActivityRowSearchText(row).toLowerCase().includes(normalizedQuery)) keys.add(activityRowKey(row));
    return keys;
  }, [groupedRows, normalizedQuery, searching]);

  const activityRows = useMemo(() => (matchingActivityKeys ? groupedRows.filter((row) => matchingActivityKeys.has(activityRowKey(row))) : groupedRows), [groupedRows, matchingActivityKeys]);

  const runningRows = useMemo(() => {
    const ordered = [...groupedRows].filter((row) => getActivityRowStatus(row) === "running").sort(compareActivityRowsByLifecycleStart);
    return matchingActivityKeys ? ordered.filter((row) => matchingActivityKeys.has(activityRowKey(row))) : ordered;
  }, [groupedRows, matchingActivityKeys]);

  const pausedGroups = useMemo(() => {
    const groups = new Map<string, { pause: AgentPause; rows: ActivityRow[] }>();
    for (const row of runningRows) {
      const pause = getActivityRowPause(row);
      if (!pause) continue;
      const key = agentPauseKey(pause);
      const group = groups.get(key);
      if (group) group.rows.push(row);
      else groups.set(key, { pause, rows: [row] });
    }
    return [...groups.entries()].map(([key, group]) => ({ key, ...group }));
  }, [runningRows]);

  const doneRows = useMemo(
    () =>
      [...activityRows]
        .filter((row) => getActivityRowStatus(row) !== "running")
        .sort((a, b) => getActivityRowCompletedAtMs(b) - getActivityRowCompletedAtMs(a) || activityRowKey(a).localeCompare(activityRowKey(b))),
    [activityRows],
  );

  const agentFileEvents = useMemo(
    () => (needActivity || searching ? mergeAgentFileEvents(activity.activities, filesFeed.files) : []),
    [needActivity, searching, activity.activities, filesFeed.files],
  );
  const agentFilesCacheRef = useRef<{ signature: string; result: Map<string, ConversationFileEntry[]> } | null>(null);
  const agentFiles = useMemo(() => {
    if (!needActivity) return new Map<string, ConversationFileEntry[]>();
    const signature = agentFilesSignature(agentFileEvents);
    const cached = agentFilesCacheRef.current;
    if (cached && cached.signature === signature) return cached.result;
    const result = deriveAgentFilesMap(agentFileEvents);
    agentFilesCacheRef.current = { signature, result };
    return result;
  }, [needActivity, agentFileEvents]);

  const searchableFiles = useMemo(
    () => (searching ? deriveConversationFiles(agentFileEvents).map((entry) => ({ entry, searchText: entry.path.toLowerCase() })) : EMPTY_SEARCHABLE_FILES),
    [agentFileEvents, searching],
  );
  const filteredFiles = useMemo(() => {
    if (!searching) return EMPTY_FILES;
    return searchableFiles.filter(({ searchText }) => searchText.includes(normalizedQuery)).map(({ entry }) => entry);
  }, [normalizedQuery, searchableFiles, searching]);

  // A watch waiting on an event has no next time, so it is found by name but is not "up next".
  const filteredSchedules = useMemo(
    () => (query ? schedules.filter((entry) => matchesQuery(entry.name, query)) : schedules.filter((entry) => !isEventIdle(entry.nextRunAtMs))),
    [schedules, query],
  );

  const [nowMs, setNowMs] = useState(() => Date.now());
  const upNext = useMemo(() => filteredSchedules.slice(0, caps.schedule), [filteredSchedules, caps.schedule]);
  const showScheduleForTimer = (!showBoard || focus === undefined) && upNext.length > 0;
  const scheduleClockActive = !searching && showScheduleForTimer;
  const wasScheduleClockActiveRef = useRef(scheduleClockActive);
  const nextDoneExpiryMs = useMemo(() => {
    if (searching || doneRows.length === 0) return null;
    let earliest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < doneRows.length; i += 1) {
      // `visibleDoneRows` uses `nowMs - completedAt <= TERMINAL_ROW_AUTOHIDE_MS`, so expiry is at +1 ms.
      const exp = getActivityRowCompletedAtMs(doneRows[i]!) + TERMINAL_ROW_AUTOHIDE_MS + 1;
      if (exp > nowMs && exp < earliest) earliest = exp;
    }
    return Number.isFinite(earliest) ? earliest : null;
  }, [doneRows, nowMs, searching]);

  // Demand-driven clock: tick every 60s while schedules are visible (syncing immediately when
  // schedules appear after a timerless interval or on resume), and sleep until the earliest
  // done-row autohide wall deadline (0 idle timers when neither applies).
  useEffect(() => {
    const wasActive = wasScheduleClockActiveRef.current;
    wasScheduleClockActiveRef.current = scheduleClockActive;
    if (searching) return;
    const cleanups: Array<() => void> = [];
    if (scheduleClockActive) {
      if (!wasActive) setNowMs(Date.now());
      const syncNow = () => {
        if (document.visibilityState === "hidden") return;
        setNowMs(Date.now());
      };
      const intervalId = window.setInterval(() => setNowMs(Date.now()), 60_000);
      window.addEventListener("focus", syncNow);
      document.addEventListener("visibilitychange", syncNow);
      cleanups.push(() => {
        window.clearInterval(intervalId);
        window.removeEventListener("focus", syncNow);
        document.removeEventListener("visibilitychange", syncNow);
      });
    }
    if (nextDoneExpiryMs !== null) {
      cleanups.push(scheduleWallDeadline(nextDoneExpiryMs, () => setNowMs(Date.now())));
    }
    if (cleanups.length === 0) return;
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [nextDoneExpiryMs, scheduleClockActive, searching]);

  const visibleDoneRows = useMemo(
    () => (searching ? doneRows.slice(0, Math.max(0, caps.activity - runningRows.length)) : doneRows.filter((row) => nowMs - getActivityRowCompletedAtMs(row) <= TERMINAL_ROW_AUTOHIDE_MS)),
    [doneRows, caps.activity, runningRows.length, searching, nowMs],
  );
  const visibleActivity = useMemo(() => {
    let room = quickSearch ? caps.activity : Number.POSITIVE_INFINITY;
    const take = (rows: readonly ActivityRow[]): ActivityRow[] => {
      const taken = rows.slice(0, Math.max(0, room));
      room -= taken.length;
      return taken;
    };
    const active = take(runningRows.filter((row) => !getActivityRowPause(row)));
    const paused = pausedGroups.map((group) => ({ ...group, rows: take(group.rows) })).filter((group) => group.rows.length > 0);
    const done = take(visibleDoneRows);
    return { active, paused, done };
  }, [caps.activity, pausedGroups, quickSearch, runningRows, visibleDoneRows]);
  const visibleFiles = useMemo(() => filteredFiles.slice(0, caps.files), [caps.files, filteredFiles]);

  const hasActivity = visibleActivity.active.length > 0 || visibleActivity.paused.length > 0 || visibleActivity.done.length > 0;
  const boardNeedsYou = showBoard ? board.board.needsYou : EMPTY_BOARD_ITEMS;
  const boardWorking = showBoard ? board.board.working : EMPTY_BOARD_ITEMS;
  const boardParked = showBoard ? board.board.parked : EMPTY_BOARD_ITEMS;
  const boardParkedOlder = showBoard ? board.board.parkedOlder : EMPTY_BOARD_ITEMS;
  const boardDone = showBoard ? board.board.done : EMPTY_BOARD_ITEMS;
  const boardEarlierDone = showBoard ? board.board.earlierDone : EMPTY_BOARD_ITEMS;
  const hasNeedsYou = visibleBrowserInteractions.length > 0 || boardNeedsYou.length > 0;
  const hasFiles = searching && visibleFiles.length > 0;
  const hasSchedule = upNext.length > 0;
  const handleScheduleDialogOpenChange = useCallback((next: boolean) => {
    if (!next) setOpenScheduleEntry(null);
  }, []);
  const dialogAffected = useMemo<ScheduleToolAffectedRef[]>(() => {
    if (!openScheduleEntry || !conversationId) return [];
    return [scheduleEntryToAffectedRef(openScheduleEntry, conversationId)];
  }, [conversationId, openScheduleEntry]);

  const openConversationFile = useOpenConversationFile(onNavigate);
  const handleOpenFile = useCallback((entry: ConversationFileEntry) => void openConversationFile(entry), [openConversationFile]);

  const handleSelectTask = useCallback(
    (task: TaskItem) => {
      if (!conversationId) return;
      openConversationFocus({ conversationId, root: { kind: "agent", threadId: task.id }, title: task.description.trim() || task.agentType || undefined });
      onNavigate?.();
    },
    [conversationId, onNavigate],
  );

  // Board items act on the conversation the shown board belongs to, never one still loading in its place.
  const boardConversationId = board.conversationId;
  const dismissBoardItem = useCallback(
    (item: (typeof boardWorking)[number]) => {
      if (boardConversationId) dismissFromBoard(boardConversationId, { items: [item] });
    },
    [boardConversationId],
  );
  // Only a question or a parked topic is the user's to clear: working topics are still underway, and
  // done ones go together with Clear done. Task rows are only ever working or done, so they have none.
  const boardItemClearable = (item: (typeof boardWorking)[number]) => item.shownState === "needs_you" || item.shownState === "parked";
  const rowTaskId = (row: ActivityRow) => (row.kind === "task" ? row.task.id : row.hierarchy.owner.id);
  // Clears everything finished: done topics (shown and earlier) leave the board, done task rows hide.
  const clearDone = useCallback(() => {
    if (!conversationId) return;
    if (boardConversationId === conversationId) {
      dismissFromBoard(conversationId, {
        items: [...boardDone, ...boardEarlierDone],
        taskIds: visibleActivity.done.map(rowTaskId),
        ifDone: true,
      });
    } else {
      dismissFromBoard(conversationId, { taskIds: visibleActivity.done.map(rowTaskId) });
    }
  }, [boardConversationId, boardDone, boardEarlierDone, conversationId, visibleActivity.done]);
  const clearDoneAction = useMemo(() => ({ label: "Clear done", onPress: clearDone }), [clearDone]);

  // Pre-compute and structurally share per-board-item checklists and static targets so updating
  // an unrelated task never breaks memo on other BoardItemRows.
  const checklistsCacheRef = useRef<Map<string, readonly BoardChecklistEntry[]>>(new Map());
  const targetsCacheRef = useRef<Map<string, BoardFocusTarget>>(new Map());
  const checklistsFor = (item: PresentedBoardItem): readonly BoardChecklistEntry[] => {
    const linked = item.tasks;
    if (!linked || linked.length === 0) return EMPTY_CHECKLISTS;
    const finished = item.shownState === "done";
    const built: BoardChecklistEntry[] = [];
    for (let i = 0; i < linked.length; i += 1) {
      const id = linked[i]!;
      if (finished && tasksById.get(id)?.status === "running") continue;
      const stepList = board.steps[id];
      if (!stepList || stepList.length === 0) continue;
      built.push({ id, steps: finished ? settleFinishedSteps(stepList) : stepList });
    }
    if (built.length === 0) return EMPTY_CHECKLISTS;
    const prev = checklistsCacheRef.current.get(item.id);
    if (prev && sameChecklists(prev, built)) return prev;
    checklistsCacheRef.current.set(item.id, built);
    return built;
  };
  const agentTargetFor = (threadId: string): BoardFocusTarget => {
    let cached = targetsCacheRef.current.get(threadId);
    if (!cached) {
      cached = { kind: "agent", threadId };
      targetsCacheRef.current.set(threadId, cached);
    }
    return cached;
  };

  const workingCount = showBoard && focus !== "inbox" ? boardWorking.length + runningRows.filter(isActivityRowWorking).length : 0;
  const foldProgress = showBoard && focus === "progress";
  const stepsOpenByDefault = foldProgress && workingCount <= 3;
  const isWorkingTaskExpanded = useCallback(
    (task: TaskItem): boolean => expandOverrides.get(task.id) ?? stepsOpenByDefault,
    [expandOverrides, stepsOpenByDefault],
  );

  const hasParked = boardParked.length > 0 || boardParkedOlder.length > 0;
  // Two-line board/email rows are ~56 pt tall; mounting just enough to cover the visible window keeps
  // the panel's opening commit small and mounts any offscreen tail once the morph settles.
  const estRowH = 2 * s.rowPy + text.row.lineHeight + text.meta.lineHeight + 4;
  const screenful = firstFill ? Math.max(4, Math.ceil(firstFill.height / estRowH) + 1) : Number.POSITIVE_INFINITY;
  const [mountedRows, setMountedRows] = useState(screenful);
  const activeEmailItems = inboxEmails ? emailItems : [];
  const rowCount =
    (focus !== "progress" ? boardNeedsYou.length + activeEmailItems.length : 0) +
    (focus !== "inbox" ? boardWorking.length + runningRows.length + boardDone.length + visibleDoneRows.length + boardEarlierDone.length : 0) +
    (focus === undefined ? boardParked.length + boardParkedOlder.length : 0);
  // Rows already present on initial mount (including deferred `firstFill` batches) skip per-row
  // enter opacity fades so they don't spawn extra offscreen isolated layers when the panel opens.
  const initialMountComplete = mountedRows >= rowCount;
  const settledMountRef = useRef(false);
  useEffect(() => {
    if (initialMountComplete) settledMountRef.current = true;
  }, [initialMountComplete]);
  const animateRowEnter = settledMountRef.current;
  const restAfterMs = firstFill?.restAfterMs;
  useEffect(() => {
    if (mountedRows >= rowCount || restAfterMs === undefined) return;
    const id = window.setTimeout(() => setMountedRows((n) => n + screenful), mountedRows === screenful ? restAfterMs : REST_BATCH_MS);
    return () => window.clearTimeout(id);
  }, [mountedRows, rowCount, restAfterMs, screenful]);
  let room = mountedRows;
  const fit = <T,>(items: readonly T[]): readonly T[] => {
    const taken = room >= items.length ? items : items.slice(0, Math.max(0, room));
    room -= taken.length;
    return taken;
  };
  const shown = {
    needsYou: focus !== "progress" ? fit(boardNeedsYou) : [],
    emails: inboxEmails ? fit(activeEmailItems) : [],
    working: focus !== "inbox" ? fit(boardWorking) : [],
    active: focus !== "inbox" ? fit(visibleActivity.active) : [],
    paused: focus !== "inbox" ? visibleActivity.paused.map((group) => ({ ...group, rows: fit(group.rows) })).filter((group) => group.rows.length > 0) : [],
    parked: focus === undefined ? fit(boardParked) : [],
    parkedOlder: focus === undefined ? fit(boardParkedOlder) : [],
    done: focus !== "inbox" ? fit(boardDone) : [],
    activeDone: focus !== "inbox" ? fit(visibleActivity.done) : [],
    earlierDone: focus !== "inbox" ? fit(boardEarlierDone) : [],
  };
  if (!hasNeedsYou && !hasActivity && !hasFiles && !hasSchedule && !showBoard) return renderEmpty ? <>{renderEmpty()}</> : null;

  const list = (rows: readonly ActivityRow[], isExpanded: (task: TaskItem) => boolean = isTaskExpanded) => (
    <TasksList
      rows={rows}
      isTaskExpanded={isExpanded}
      isCompactTaskExpanded={isExpanded}
      onToggleTask={toggleTask}
      onSelectTask={handleSelectTask}
      agentFiles={agentFiles}
      onOpenFile={handleOpenFile}
      steps={board.steps}
      animateEnter={animateRowEnter}
    />
  );
  const boardRow = (item: PresentedBoardItem, dot = false, openByDefault = false) => {
    if (!conversationId) return null;
    const linked = item.tasks ?? [];
    const primaryTask = linked.length > 0 ? tasksById.get(linked[0]!) : undefined;
    const resolvedChecklists = checklistsFor(item);
    const expanded = boardItemOverrides.get(item.id) ?? openByDefault;
    const onDismiss = boardConversationId === conversationId && boardItemClearable(item) ? dismissBoardItem : undefined;
    const taskLine = item.shownState !== "working" || board.taskLineItems.has(item.id);
    // Single-task topics always target that task directly; items without `seq` also never need chat messages.
    if (linked.length !== 1 && item.seq !== undefined) {
      return (
        <BoardItemRowWithMessages
          key={item.id}
          item={item}
          conversationId={conversationId}
          primaryTask={primaryTask}
          resolvedChecklists={resolvedChecklists}
          expanded={expanded}
          onToggle={toggleBoardItem}
          onDismiss={onDismiss}
          dot={dot}
          taskLine={taskLine}
          onNavigate={onNavigate}
        />
      );
    }
    const resolvedTarget = linked[0] ? agentTargetFor(linked[0]) : null;
    return (
      <BoardItemRow
        key={item.id}
        item={item}
        conversationId={conversationId}
        primaryTask={primaryTask}
        resolvedChecklists={resolvedChecklists}
        resolvedTarget={resolvedTarget}
        expanded={expanded}
        onToggle={toggleBoardItem}
        onDismiss={onDismiss}
        dot={dot}
        taskLine={taskLine}
        onNavigate={onNavigate}
      />
    );
  };

  if (showBoard) {
    const showNeeds = focus !== "progress";
    const showProgress = focus !== "inbox";
    const showParked = focus === undefined && hasParked;
    // Working's number is the top pill's: what is actually working (`isActivityRowWorking`), so a
    // paused or waiting task is listed here but not counted. Counting every running row, then its
    // pause groups on top, put a paused task in twice and the panel's number over the pill's.
    const workingCount = showProgress ? boardWorking.length + runningRows.filter(isActivityRowWorking).length : 0;
    // The section still shows while only paused or waiting tasks remain, under their own labels.
    const hasWorking = showProgress && (boardWorking.length > 0 || runningRows.length > 0);
    const emailCount = inboxEmails ? emailItems.length : 0;
    const needsCount = showNeeds ? visibleBrowserInteractions.length + boardNeedsYou.length + emailCount : 0;
    const doneCount = showProgress ? boardDone.length + visibleActivity.done.length : 0;
    const hasDone = doneCount > 0 || (showProgress && boardEarlierDone.length > 0);
    const showSchedule = focus === undefined && hasSchedule;
    // The Progress popover folds its sections so a long run of tasks doesn't scroll forever.
    const foldProgress = focus === "progress";
    // In the Progress popover each running item shows its steps while 1–3 run; with 4+ they start
    // folded to their one line. Either way the user's own unfold or fold sticks.
    const stepsOpenByDefault = foldProgress && workingCount <= 3;
    const isWorkingTaskExpanded = (task: TaskItem): boolean => expandOverrides.get(task.id) ?? stepsOpenByDefault;
    // Progress always shows its calm "nothing running" line, even with nothing done yet; the other focuses fall back to their empty state.
    if (focus !== undefined && !foldProgress && needsCount === 0 && !hasWorking && !hasDone) return renderEmpty ? <>{renderEmpty()}</> : null;
    // A section's label earns its line only beside another section; alone, the row icons say it.
    const sections = [needsCount > 0, hasWorking, showParked, hasDone].filter(Boolean).length;
    const heads: string[] = [];
    const head = (label: string, action?: { label: string; onPress: () => void }) => {
      // Done keeps its line for its Clear even alone.
      if (sections <= 1 && !action) return null;
      const first = heads.length === 0;
      heads.push(label);
      return <BoardSectionHead label={label} first={first} {...(action ? { action } : {})} />;
    };
    const overviewPadX = variant === "overview" ? 8 : 0;
    const overviewPadBottom = variant === "overview" ? 10 : 0;
    return (
      <>
        {/* Each edge fades in as rows run past it, so a long board reads as scrolling rather than cut off.
            Avoid `cache={panelOpening}` here: while the panel morphs open its size changes every frame
            and its scrolled content exceeds MAX_CACHE_DIM (2048 px), forcing a 1344x2880 Rgba16Float
            offscreen `isolated group` pass on every frame on top of `ride_clip`. */}
        <col id="workspace-sections" maxH="100%" shrink minH={0} scrollY scrollFade={BOARD_FADE}>
          <col shrink={false} pt={s.pad.top} px={s.pad.x + overviewPadX} pb={s.pad.bottom + overviewPadBottom} layout={0.18} gap={2}>
            {needsCount > 0 ? (
              <col role="list" label="Needs you" gap={2}>
                {inboxEmails ? (heads.push("Needs you"), <InboxNeedsYouHead first onNavigate={onNavigate} />) : head("Needs you")}
                {visibleBrowserInteractions.length > 0 ? <CloudBrowserNeedsYouList interactions={visibleBrowserInteractions} onNavigate={onNavigate} /> : null}
                {boardNeedsYou.map((item) => boardRow(item, true))}
                {inboxEmails ? <InboxEmailRows items={emailItems} onNavigate={onNavigate} /> : null}
              </col>
            ) : null}
            {foldProgress && !hasWorking ? (
              hasDone ? (
                <row id="progress-nothing-running" w="full" px={8} pt={8} pb={4} align="center">
                  <text {...look(13, 400, { lh: 1.4 })} color={tk.c.textWeak} nowrap truncate>
                    {NOTHING_IN_PROGRESS}
                  </text>
                </row>
              ) : (
                <EmptyState id="progress-nothing-running" motif="working" size="compact" title={NOTHING_IN_PROGRESS} />
              )
            ) : null}
            {hasWorking ? (
              <col role="list" label="Working" gap={2}>
                {foldProgress ? (
                  (heads.push("Working"),
                  (
                    <ProgressFoldHead label="Working" count={workingCount} first={heads.length === 1} />
                  ))
                ) : (
                  head("Working")
                )}
                <col gap={2} minW={0}>
                  {boardWorking.map((item) => boardRow(item, false, stepsOpenByDefault))}
                  {visibleActivity.active.length > 0 ? list(visibleActivity.active, isWorkingTaskExpanded) : null}
                  {visibleActivity.paused.map((group) => (
                    <col key={group.key} mt={6}>
                      <text {...text.label} color={tk.c.textWeak} mb={2} nowrap truncate>
                        {agentPauseLabel(group.pause)}
                      </text>
                      {list(group.rows, isWorkingTaskExpanded)}
                    </col>
                  ))}
                </col>
              </col>
            ) : null}
            {showParked ? (
              <col role="list" label="Parked" gap={2}>
                {head("Parked")}
                {shown.parked.map((item) => boardRow(item))}
                {boardParkedOlder.length > 0 ? (
                  <BoardFold label={`Older · ${boardParkedOlder.length}`} open={openFolds.older} onToggle={toggleOlderFold}>
                    {boardParkedOlder.map((item) => boardRow(item))}
                  </BoardFold>
                ) : null}
              </col>
            ) : null}
            {hasDone ? (
              <col role="list" label="Done" gap={2}>
                {foldProgress ? (
                  (heads.push("Done"),
                  (
                    <ProgressFoldHead
                      label="Done"
                      count={doneCount + boardEarlierDone.length}
                      open={progressFolds.done}
                      first={heads.length === 1}
                      action={clearDoneAction}
                      onToggle={toggleDoneFold}
                    />
                  ))
                ) : (
                  head("Done", clearDoneAction)
                )}
                <Reveal open={!foldProgress || progressFolds.done}>
                  <col gap={2} minW={0}>
                    {boardDone.map((item) => boardRow(item))}
                    {visibleActivity.done.length > 0 ? list(visibleActivity.done) : null}
                    {boardEarlierDone.length > 0 ? (
                      <BoardFold label={`Earlier · ${boardEarlierDone.length}`} open={openFolds.earlier} onToggle={toggleEarlierFold}>
                        {boardEarlierDone.map((item) => boardRow(item))}
                      </BoardFold>
                    ) : null}
                  </col>
                </Reveal>
              </col>
            ) : null}
          </col>
          {showSchedule ? (
            <WorkspaceSection title="Schedule" sectionId="schedule">
              <col gap={2}>
                {upNext.map((entry) => (
                  <row key={`${entry.kind}:${entry.id}`} role="button" focusable label={entry.name.trim()} align="center" gap={s.rowGap - 2} minW={0} py={s.rowPy - 2} px={s.rowPx} mx={-s.rowPx} my={-1} radius={s.radius - 2} hoverFill={stripLook(tk).hover} motion={{ dur: 0.12 }} onPress={() => setOpenScheduleEntry(entry)} hoverGroup>
                    <text {...scheduleRowText} color={tk.c.textBase} hoverColor={tk.c.textStrong} grow={1} minW={0} nowrap truncate>
                      {entry.name.trim()}
                    </text>
                    <text {...look(s.meta, 500, { em: 0 })} color={tk.c.textWeak} shrink={false} nowrap>
                      {formatNextRun(entry.nextRunAtMs, nowMs)}
                    </text>
                  </row>
                ))}
              </col>
            </WorkspaceSection>
          ) : null}
        </col>
        {openScheduleEntry !== null ? (
          <ScheduleDetailsDialog
            open
            onOpenChange={handleScheduleDialogOpenChange}
            affected={dialogAffected}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <col id="workspace-sections" maxH="100%" shrink minH={0} scrollY px={variant === "overview" ? 8 : 0} pb={variant === "overview" ? 10 : 0}>
        {hasNeedsYou ? (
          <WorkspaceSection title={t("cloudBrowser.needsYou.title")} sectionId="needs-you">
            <CloudBrowserNeedsYouList interactions={visibleBrowserInteractions} onNavigate={onNavigate} />
          </WorkspaceSection>
        ) : null}
        {hasActivity ? (
          <WorkspaceSection title="Activity" sectionId="activity" hideHeader>
            {visibleActivity.active.length > 0 ? list(visibleActivity.active) : null}
            {visibleActivity.paused.map((group, index) => (
              <col key={group.key} mt={index > 0 || visibleActivity.active.length > 0 ? 12 : 0}>
                <text {...text.label} color={tk.c.textWeak} mb={2} nowrap truncate>
                  {agentPauseLabel(group.pause)}
                </text>
                {list(group.rows)}
              </col>
            ))}
            {visibleActivity.done.length > 0 ? (
              <col mt={visibleActivity.paused.length > 0 ? 12 : visibleActivity.active.length > 0 ? 2 : 0}>
                {!searching ? <BoardSectionHead label="Done" first={visibleActivity.active.length === 0 && visibleActivity.paused.length === 0} action={clearDoneAction} /> : null}
                {list(visibleActivity.done)}
              </col>
            ) : null}
          </WorkspaceSection>
        ) : null}
        {hasFiles ? (
          <WorkspaceSection title="Files" sectionId="files">
            <col gap={2}>
              {visibleFiles.map((file) => (
                <FileRow key={file.path} file={file} onOpen={handleOpenFile} />
              ))}
            </col>
          </WorkspaceSection>
        ) : null}
        {hasSchedule ? (
          <WorkspaceSection title="Schedule" sectionId="schedule">
            <col gap={2}>
              {upNext.map((entry) => (
                <row key={`${entry.kind}:${entry.id}`} role="button" focusable label={entry.name.trim()} align="center" gap={s.rowGap - 2} minW={0} py={s.rowPy - 2} px={s.rowPx} mx={-s.rowPx} my={-1} radius={s.radius - 2} hoverFill={stripLook(tk).hover} motion={{ dur: 0.12 }} onPress={() => setOpenScheduleEntry(entry)} hoverGroup>
                  <text {...scheduleRowText} color={tk.c.textBase} hoverColor={tk.c.textStrong} grow={1} minW={0} nowrap truncate>
                    {entry.name.trim()}
                  </text>
                  <text {...look(s.meta, 500, { em: 0 })} color={tk.c.textWeak} shrink={false} nowrap>
                    {formatNextRun(entry.nextRunAtMs, nowMs)}
                  </text>
                </row>
              ))}
            </col>
          </WorkspaceSection>
        ) : null}
      </col>
      {openScheduleEntry !== null ? (
        <ScheduleDetailsDialog
          open
          onOpenChange={handleScheduleDialogOpenChange}
          affected={dialogAffected}
        />
      ) : null}
    </>
  );
});
