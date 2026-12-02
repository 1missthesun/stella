import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { useT, useTPlural } from "@/shared/i18n";
import { useUiState } from "@/context/ui-state";
import { useConversationSchedules, type ScheduleEntry } from "@/global/schedule/use-conversation-schedules";
import { formatNextRun } from "@stella/contracts/schedule-format";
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
import { Icon, Icons } from "../../kit";
import { look, mixOklch, useTokens } from "../../theme";
import { ActivityTaskLabel, AgentAssistantUpdates, CompactChildState, TaskStatusIcon, stripLook, useActivityScale, useActivityText } from "./activity-rows";
import { currentStepText, plainLine, type TaskStep } from "@stella/contracts/backend/activity";
import { useChatMessages } from "@/context/use-chat-messages";
import { BoardFold, BoardItemRow, BoardSectionHead, OpenAction, Reveal, StepChecklist, useActivityBoard, useRowControls } from "./ActivityBoard";
import { dismissFromBoard, hiddenTaskIds, useBoardDismissals } from "./board-dismissals";
import { InboxEmailRows, InboxNeedsYouHead, useInboxEmailItems } from "./InboxEmailRows";
import { usePanelOpening } from "../topbar/chrome";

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

function FileRow({ file, onOpen }: { file: ConversationFileEntry; onOpen: (file: ConversationFileEntry) => void }) {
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
}

const TaskRow = memo(function TaskRow({
  task,
  expanded,
  onToggle,
  onSelect,
  onDismiss,
  files,
  onOpenFile,
  metaText,
  childContent,
  compactChildren,
  compactFailurePriority = false,
  isTopLevel,
  steps,
  animateEnter = true,
}: {
  task: TaskItem;
  expanded: boolean;
  onToggle: (taskId: string, nextExpanded: boolean) => void;
  onSelect: (task: TaskItem) => void;
  /** Clears a finished task's row off the board. */
  onDismiss?: (task: TaskItem) => void;
  files: ReadonlyArray<ConversationFileEntry>;
  onOpenFile: (entry: ConversationFileEntry) => void;
  metaText?: string;
  childContent?: ReactNode;
  compactChildren?: readonly ActivityRow[];
  compactFailurePriority?: boolean;
  isTopLevel: boolean;
  /** The task's step checklist, when it keeps one. */
  steps?: readonly TaskStep[];
  animateEnter?: boolean;
}) {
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
  const label = task.description.trim();
  const sourceLabel = taskSourceLabel(task);
  const hasSubagents = Boolean(compactChildren);
  const paused = task.status === "running" && Boolean(task.paused);
  const waiting = !paused && Boolean(task.waitingFor);
  const agentUpdates = !hasSubagents && task.status === "running" ? getTaskAgentUpdates(task) : EMPTY_UPDATES;
  const [filesExpanded, setFilesExpanded] = useState(false);
  const hasAgentUpdates = agentUpdates.length > 0;
  const parentDetail = compactChildren
    ? task.status === "running"
      ? task.statusText?.trim() && task.statusText.trim() !== task.description.trim()
        ? task.statusText.trim()
        : undefined
      : task.outputPreview?.trim() || undefined
    : undefined;
  const hasFiles = files.length > 0;
  const previewFiles = files.slice(0, FILE_CHIP_PREVIEW);
  const extraFiles = files.slice(FILE_CHIP_PREVIEW);
  const compactTasks = useMemo(() => (compactChildren ? flattenActivityTasks(compactChildren) : undefined), [compactChildren]);
  const compactSummary = useMemo(() => (compactTasks ? summarizeCompactActivity(compactTasks) : undefined), [compactTasks]);
  const compactMotionActive = windowFocused && task.status === "running" && (compactSummary?.runningCount ?? 0) > 0;
  const hasSteps = Boolean(steps && steps.length > 0) && !compactChildren;
  const hasDetail = Boolean(childContent) || Boolean(parentDetail) || hasAgentUpdates || hasFiles || hasSteps;
  const detailOpen = expanded && hasDetail;
  // Folded, one line under its title: the step it's on, else the newest thing it said; open, the
  // detail shows it instead.
  const foldedLine =
    task.status !== "running"
      ? undefined
      : hasSteps
        ? currentStepText(steps)
        : hasAgentUpdates
          ? plainLine(agentUpdates[agentUpdates.length - 1]!) || undefined
          : undefined;
  const toggleText = text.label;
  const title =
    paused && task.paused ? `${label} — ${agentPauseLabel(task.paused)}` : waiting && task.statusText ? `${label} — ${task.statusText}` : task.longCall && metaText ? `${label} — ${metaText}` : label;
  const dimCompact = task.status === "completed" || task.status === "canceled";
  // Lit by the pointer, or by focus only when it's visible (the keyboard's).
  const lit = hovered || focused;
  const keyboardFocus = (on: boolean, visible: boolean) => setFocused(on && visible);
  const toggle = () => onToggle(task.id, !expanded);
  const open = () => onSelect(task);
  const openLabel = task.source === "claude-native" ? "Open Claude conversation" : "Open task";
  const titleLineH = Math.round(s.title * 1.4);
  const controls = useRowControls({
    title: label || "Activity",
    lit,
    expandable: hasDetail,
    expanded,
    onToggle: toggle,
    onDismiss: onDismiss && task.status !== "running" ? () => onDismiss(task) : undefined,
    onFocus: keyboardFocus,
    top: Math.max(0, Math.round(s.rowPy - 1 + titleLineH / 2 - s.chevron / 2)),
  });
  const head = (
    <>
      <TaskStatusIcon status={task.status} waiting={waiting} paused={paused} />
      <ActivityTaskLabel task={task} text={label} isTopLevel={isTopLevel} color={lit ? t.c.textStrong : t.c.textBase} />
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
                startedAtMs={task.startedAtMs}
                running={task.status === "running"}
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
          {childContent ? <col ml={-indent}>{childContent}</col> : null}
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
  onDismissTask,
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
  onDismissTask?: (task: TaskItem) => void;
  agentFiles: ReadonlyMap<string, ConversationFileEntry[]>;
  onOpenFile: (entry: ConversationFileEntry) => void;
  nested?: boolean;
  steps?: Readonly<Record<string, readonly TaskStep[]>>;
  animateEnter?: boolean;
}) {
  const t = useT();
  const s = useActivityScale();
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
            {...(onDismissTask && !nested ? { onDismiss: onDismissTask } : {})}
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
            task={row.hierarchy.status === row.hierarchy.owner.status ? row.hierarchy.owner : { ...row.hierarchy.owner, status: row.hierarchy.status }}
            expanded={isCompactTaskExpanded(row.hierarchy.owner)}
            onToggle={onToggleTask}
            onSelect={onSelectTask}
            {...(onDismissTask && !nested ? { onDismiss: onDismissTask } : {})}
            files={agentFiles.get(row.hierarchy.owner.id) ?? EMPTY_FILES}
            onOpenFile={onOpenFile}
            isTopLevel={!nested}
            animateEnter={animateEnter}
            compactChildren={row.hierarchy.children}
            compactFailurePriority={row.hierarchy.owner.status === "running"}
            childContent={
              <TasksList
                rows={row.hierarchy.children}
                isTaskExpanded={isTaskExpanded}
                isCompactTaskExpanded={isCompactTaskExpanded}
                onToggleTask={onToggleTask}
                onSelectTask={onSelectTask}
                agentFiles={agentFiles}
                onOpenFile={onOpenFile}
                nested
                animateEnter={animateEnter}
                {...(steps ? { steps } : {})}
              />
            }
          />
        ),
      )}
    </col>
  );
});

/** desktop-ui's `CloudBrowserNeedsYouList`: sign-ins a cloud browser waits on, each opening its takeover. */
function CloudBrowserNeedsYouList({ interactions, onNavigate }: { interactions: readonly CloudBrowserInteractionSummary[]; onNavigate?: () => void }) {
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
}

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

function ProgressFoldHead({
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
}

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
  const needActivity = focus !== "inbox";
  const emailItems = useInboxEmailItems(inboxEmails);
  const t = useT();
  const tk = useTokens();
  const s = useActivityScale();
  const text = useActivityText();
  const scheduleRowText = text.row;
  const chat = useChatRuntime();
  const { state } = useUiState();

  const conversationId = state.conversationId;
  const activity = chat.conversation.activity;
  const allTasks = chat.conversation.tasks;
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

  const messages = useChatMessages();
  const board = useActivityBoard(conversationId, allTasks);
  const showBoard = !searching && (board.itemCount > 0 || focus !== undefined);
  // Board items the user unfolded or folded; the rest follow their section's default.
  const [boardItemOverrides, setBoardItemOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const toggleBoardItem = useCallback((id: string, next: boolean) => {
    setBoardItemOverrides((prev) => new Map(prev).set(id, next));
  }, []);
  const [openFolds, setOpenFolds] = useState<{ older: boolean; earlier: boolean }>({ older: false, earlier: false });
  // Progress popover: Working is always open and Done starts folded.
  const [progressFolds, setProgressFolds] = useState<{ done: boolean }>({ done: false });

  const dismissals = useBoardDismissals();
  // Task rows the user cleared off the board on this computer.
  const hiddenTasks = useMemo(() => (conversationId ? hiddenTaskIds(conversationId) : new Set<string>()), [conversationId, dismissals]);
  const groupedRows = useMemo(() => {
    if (!needActivity) return [] as ActivityRow[];
    const rows = groupActivityTasks(deriveTopLevelActivityTasks(allTasks)).filter(
      (row) => !hiddenTasks.has(row.kind === "task" ? row.task.id : row.hierarchy.owner.id),
    );
    // A task a shown topic links to is that topic's row; its own row would repeat it.
    if (!showBoard || board.linkedTaskIds.size === 0) return rows;
    return rows.filter((row) => !board.linkedTaskIds.has(row.kind === "task" ? row.task.id : row.hierarchy.owner.id));
  }, [needActivity, allTasks, board.linkedTaskIds, showBoard, hiddenTasks]);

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
    () => (searching ? deriveConversationFiles(agentFileEvents).map((entry) => ({ entry, searchText: entry.path.toLowerCase() })) : []),
    [searching, agentFileEvents],
  );
  const filteredFiles = useMemo(() => {
    if (!searching) return EMPTY_FILES;
    return searchableFiles.filter(({ searchText }) => searchText.includes(normalizedQuery)).map(({ entry }) => entry);
  }, [normalizedQuery, searchableFiles, searching]);

  // A watch waiting on an event has no next time, so it is found by name but is not "up next".
  const filteredSchedules = useMemo(
    () => (query ? schedules.filter((entry) => matchesQuery(entry.name, query)) : schedules),
    [schedules, query],
  );

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (searching) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [searching]);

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
  const upNext = useMemo(() => filteredSchedules.slice(0, caps.schedule), [filteredSchedules, caps.schedule]);

  const hasActivity = visibleActivity.active.length > 0 || visibleActivity.paused.length > 0 || visibleActivity.done.length > 0;
  const boardNeedsYou = showBoard ? board.board.needsYou : [];
  const boardWorking = showBoard ? board.board.working : [];
  const boardParked = showBoard ? board.board.parked : [];
  const boardParkedOlder = showBoard ? board.board.parkedOlder : [];
  const boardDone = showBoard ? board.board.done : [];
  const boardEarlierDone = showBoard ? board.board.earlierDone : [];
  const hasNeedsYou = visibleBrowserInteractions.length > 0 || boardNeedsYou.length > 0;
  const hasFiles = searching && visibleFiles.length > 0;
  const hasSchedule = upNext.length > 0;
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

  const dismissTask = useCallback(
    (task: TaskItem) => {
      if (conversationId) dismissFromBoard(conversationId, { taskIds: [task.id] });
    },
    [conversationId],
  );
  // Board items act on the conversation the shown board belongs to, never one still loading in its place.
  const boardConversationId = board.conversationId;
  const dismissBoardItem = useCallback(
    (item: (typeof boardWorking)[number]) => {
      if (boardConversationId) dismissFromBoard(boardConversationId, { items: [item] });
    },
    [boardConversationId],
  );
  const rowTaskId = (row: ActivityRow) => (row.kind === "task" ? row.task.id : row.hierarchy.owner.id);
  // Clears everything finished: done topics (shown and earlier) leave the board, done task rows hide.
  const clearDone = () => {
    if (!conversationId) return;
    if (boardConversationId === conversationId) {
      dismissFromBoard(conversationId, {
        items: [...boardDone, ...boardEarlierDone],
        taskIds: visibleActivity.done.map(rowTaskId),
        ifDone: true,
      });
    }
    else dismissFromBoard(conversationId, { taskIds: visibleActivity.done.map(rowTaskId) });
  };
  const clearDoneAction = { label: "Clear done", onPress: clearDone };

  const hasParked = boardParked.length > 0 || boardParkedOlder.length > 0;
  const panelOpening = usePanelOpening();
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
      onDismissTask={dismissTask}
      agentFiles={agentFiles}
      onOpenFile={handleOpenFile}
      steps={board.steps}
      animateEnter={animateRowEnter}
    />
  );
  const boardRow = (item: (typeof boardWorking)[number], dot = false, openByDefault = false) =>
    conversationId ? (
      <BoardItemRow
        key={item.id}
        item={item}
        conversationId={conversationId}
        messages={messages}
        steps={board.steps}
        tasks={allTasks}
        expanded={boardItemOverrides.get(item.id) ?? openByDefault}
        onToggle={toggleBoardItem}
        {...(boardConversationId === conversationId ? { onDismiss: dismissBoardItem } : {})}
        dot={dot}
        taskLine={item.shownState !== "working" || board.taskLineItems.has(item.id)}
        animateEnter={animateRowEnter}
        onNavigate={onNavigate}
      />
    ) : null;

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
        {/* Each edge fades in as rows run past it, so a long board reads as scrolling rather than cut off. */}
        <col id="workspace-sections" maxH="100%" shrink minH={0} scrollY scrollFade={BOARD_FADE} cache={panelOpening}>
          <col shrink={false} pt={s.pad.top} px={s.pad.x + overviewPadX} pb={s.pad.bottom + overviewPadBottom} layout={0.18} gap={2}>
            {needsCount > 0 ? (
              <col role="list" label="Needs you" gap={2}>
                {inboxEmails ? (heads.push("Needs you"), <InboxNeedsYouHead first onNavigate={onNavigate} />) : head("Needs you")}
                {visibleBrowserInteractions.length > 0 ? <CloudBrowserNeedsYouList interactions={visibleBrowserInteractions} onNavigate={onNavigate} /> : null}
                {shown.needsYou.map((item) => boardRow(item, true))}
                {inboxEmails && shown.emails.length > 0 ? <InboxEmailRows items={shown.emails} onNavigate={onNavigate} /> : null}
              </col>
            ) : null}
            {foldProgress && !hasWorking ? (
              <row id="progress-nothing-running" w="full" px={8} pt={8} pb={hasDone ? 4 : 8} align="center">
                <text {...look(13, 400, { lh: 1.4 })} color={tk.c.textWeak} nowrap truncate>
                  {NOTHING_IN_PROGRESS}
                </text>
              </row>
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
                  {shown.working.map((item) => boardRow(item, false, stepsOpenByDefault))}
                  {shown.active.length > 0 ? list(shown.active, isWorkingTaskExpanded) : null}
                  {shown.paused.map((group) => (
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
                  <BoardFold label={`Older · ${boardParkedOlder.length}`} open={openFolds.older} onToggle={() => setOpenFolds((prev) => ({ ...prev, older: !prev.older }))}>
                    {shown.parkedOlder.map((item) => boardRow(item))}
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
                      onToggle={() => setProgressFolds((prev) => ({ ...prev, done: !prev.done }))}
                    />
                  ))
                ) : (
                  head("Done", clearDoneAction)
                )}
                <Reveal open={!foldProgress || progressFolds.done}>
                  <col gap={2} minW={0}>
                    {shown.done.map((item) => boardRow(item))}
                    {shown.activeDone.length > 0 ? list(shown.activeDone) : null}
                    {boardEarlierDone.length > 0 ? (
                      <BoardFold label={`Earlier · ${boardEarlierDone.length}`} open={openFolds.earlier} onToggle={() => setOpenFolds((prev) => ({ ...prev, earlier: !prev.earlier }))}>
                        {shown.earlierDone.map((item) => boardRow(item))}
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
        <ScheduleDetailsDialog
          open={openScheduleEntry !== null}
          onOpenChange={(next) => {
            if (!next) setOpenScheduleEntry(null);
          }}
          affected={dialogAffected}
        />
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
      <ScheduleDetailsDialog
        open={openScheduleEntry !== null}
        onOpenChange={(next) => {
          if (!next) setOpenScheduleEntry(null);
        }}
        affected={dialogAffected}
      />
    </>
  );
});
