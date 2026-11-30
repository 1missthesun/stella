import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  currentStepText,
  mergeBoardTaskStatus,
  plainLine,
  presentBoard,
  stepOutcomeShown,
  type ActivitySnapshot,
  type BoardTaskStatus,
  type PresentedBoard,
  type PresentedBoardItem,
  type TaskStep,
} from "@stella/contracts/backend/activity";
import type { MessageRecord } from "@stella/contracts/local-chat";
import { useBackendView } from "@/platform/backend/use-backend-view";
import type { TaskItem } from "@/features/chat/lib/event-transforms";
import { openConversationFocus } from "@/features/chat/services/conversation-focus-store";
import { Icon, Icons, type IconData } from "../../kit";
import { mixOklch, useTokens } from "../../theme";
import { stripLook, useActivityScale, useActivityText } from "./activity-rows";
import { STATUS_GLYPHS } from "./status-glyphs";

const EMPTY_SNAPSHOT: ActivitySnapshot = { items: [], steps: {}, tasks: {} };
const NOW_TICK_MS = 60_000;
const ROW_ENTER = { opacity: 0, dur: 0.28 } as const;
const ROW_EXIT = { opacity: 0, dur: 0.14 } as const;

const boardTaskStatus = (task: TaskItem): BoardTaskStatus => ({
  status:
    task.status === "running"
      ? task.waitingFor
        ? "waiting"
        : "running"
      : task.status === "completed"
        ? "completed"
        : task.status === "error"
          ? "failed"
          : "canceled",
  ...(task.description.trim() ? { title: task.description.trim() } : {}),
  ...(task.outputPreview?.trim() ? { result: task.outputPreview.trim() } : {}),
  ...(task.completedAtMs !== undefined ? { finishedAt: task.completedAtMs } : {}),
});

export type ActivityBoardModel = {
  board: PresentedBoard;
  /** Step checklists per task id. */
  steps: Readonly<Record<string, readonly TaskStep[]>>;
  /** Tasks some shown item links to (their own rows would repeat the item). */
  linkedTaskIds: ReadonlySet<string>;
  /** Items the board shows. */
  itemCount: number;
};

/**
 * The conversation's board (`activity.get`) as it shows now: what the account knows of its linked
 * tasks, overlaid with this device's own view of them, so a working topic turns done the moment its
 * task finishes here.
 */
export function useActivityBoard(conversationId: string | null | undefined, tasks: readonly TaskItem[]): ActivityBoardModel {
  const view = useBackendView("activity.get", conversationId ? { conversationId } : "skip", { keepPreviousValue: true });
  const snapshot = view.value ?? EMPTY_SNAPSHOT;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => window.clearInterval(id);
  }, []);
  return useMemo(() => {
    const known: Record<string, BoardTaskStatus> = { ...snapshot.tasks };
    for (const task of tasks) known[task.id] = mergeBoardTaskStatus(snapshot.tasks[task.id], boardTaskStatus(task));
    const board = presentBoard(snapshot.items, known, Math.max(now, Date.now()), snapshot.steps);
    const steps: Record<string, readonly TaskStep[]> = {};
    for (const [id, entry] of Object.entries(snapshot.steps)) if (entry.steps.length > 0) steps[id] = entry.steps;
    const linkedTaskIds = new Set<string>();
    const shown = [...board.needsYou, ...board.working, ...board.done];
    for (const item of shown) for (const id of item.tasks ?? []) linkedTaskIds.add(id);
    const itemCount = shown.length + board.parked.length + board.parkedOlder.length;
    return { board, steps, linkedTaskIds, itemCount };
  }, [snapshot, tasks, now]);
}

/** The loaded message the item came up in, for opening it in focus. */
const messageForSeq = (messages: readonly MessageRecord[], seq: number | undefined): MessageRecord | undefined =>
  seq === undefined ? undefined : messages.find((message) => message.sequence === seq);

/**
 * Where an item opens in the focus overlay: its task, where the work and its report are, else the
 * message it came up in. Never a scroll of the chat.
 */
export const focusTargetFor = (
  item: PresentedBoardItem,
  messages: readonly MessageRecord[],
): { kind: "message"; id: string } | { kind: "agent"; threadId: string } | undefined => {
  const task = item.tasks?.[0];
  if (task) return { kind: "agent", threadId: task };
  const message = messageForSeq(messages, item.seq);
  return message ? { kind: "message", id: message._id } : undefined;
};

export function BoardSectionHead({ label, first }: { label: string; first?: boolean }) {
  const t = useTokens();
  const s = useActivityScale();
  const text = useActivityText();
  return (
    <row minH={Math.round(s.label * 1.45)} mt={first ? 0 : s.sectionMt} mb={s.sectionMb} pl={2} align="center">
      <text {...text.label} color={mixOklch(t.c.foreground, 44, "transparent")} nowrap truncate>
        {label}
      </text>
    </row>
  );
}

const STEP_ICON: Record<TaskStep["status"], IconData> = {
  done: STATUS_GLYPHS.done,
  in_progress: STATUS_GLYPHS.working,
  pending: STATUS_GLYPHS.pending,
  skipped: STATUS_GLYPHS.skipped,
};

const REVEAL_S = 0.24;

/**
 * Content that slides open and shut under its row: its height rides `layout` from 0 to its own,
 * and it stays mounted once opened so closing animates too.
 */
export function Reveal({ open, children }: { open: boolean; children?: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  return (
    <col w="full" minW={0} h={open ? undefined : 0} clip={0} layout={REVEAL_S} inert={!open}>
      {mounted || open ? (
        <col w="full" minW={0} opacity={open ? 1 : 0} motion={{ dur: open ? REVEAL_S : REVEAL_S * 0.6 }} enter={{ opacity: 0, dur: REVEAL_S }}>
          {children}
        </col>
      ) : null}
    </col>
  );
}

/** A task's step checklist: what's done, what runs now, what's left. An outcome shows only when it adds to its step. */
export const StepChecklist = memo(function StepChecklist({ steps }: { steps: readonly TaskStep[] }) {
  const t = useTokens();
  const s = useActivityScale();
  const text = useActivityText();
  const rowText = text.step;
  return (
    <col role="list" label="Steps" gap={s.stepGap} minW={0}>
      {steps.map((step) => {
        const running = step.status === "in_progress";
        const quiet = step.status === "pending" || step.status === "skipped";
        const outcome = step.status === "done" ? stepOutcomeShown(step) : undefined;
        return (
          <row key={step.key} gap={s.stepGapX} align="start" minW={0}>
            <box w={s.stepIconBox} h={Math.round(s.step * 1.35)} center shrink={false} inert>
              <Icon
                icon={STEP_ICON[step.status]}
                size={running ? s.stepIcon + 1 : step.status === "done" ? s.stepIcon + 0.5 : s.stepIcon}
                color={running ? t.c.interactive : t.c.textWeak}
                opacity={quiet ? 0.38 : step.status === "done" ? 0.78 : undefined}
                spin={running ? 1.4 : undefined}
              />
            </box>
            <col grow={1} minW={0} gap={1}>
              <text {...rowText} weight={running ? 500 : 400} color={running ? t.c.textStrong : quiet ? t.c.textWeak : t.c.textBase} maxLines={2} truncate>
                {plainLine(running && step.activeForm ? step.activeForm : step.subject)}
              </text>
              {outcome ? (
                <text {...text.meta} color={t.c.textWeak} maxLines={2} truncate>
                  {outcome}
                </text>
              ) : null}
            </col>
          </row>
        );
      })}
    </col>
  );
});

/** Whether a line already shows in these checklists (a step, its running form or its outcome). */
const inChecklists = (line: string, lists: readonly { steps: readonly TaskStep[] }[]): boolean =>
  lists.some((list) => list.steps.some((step) => [step.subject, step.activeForm, step.outcome].some((text) => text !== undefined && plainLine(text) === line)));

/**
 * One topic on the board: its title and one line (the step it's on, its outcome or its open
 * question). Pressing it opens the topic in focus (the overlay over the chat, never a scroll); a
 * topic with a checklist unfolds it from the chevron at its end.
 */
export const BoardItemRow = memo(function BoardItemRow({
  item,
  conversationId,
  messages,
  steps,
  tasks,
  expanded,
  onToggle,
  dot = false,
  onNavigate,
}: {
  item: PresentedBoardItem;
  conversationId: string;
  messages: readonly MessageRecord[];
  steps: Readonly<Record<string, readonly TaskStep[]>>;
  tasks: readonly TaskItem[];
  expanded: boolean;
  onToggle: (id: string, next: boolean) => void;
  dot?: boolean;
  onNavigate?: () => void;
}) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  const rowText = text.row;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const linked = item.tasks ?? [];
  const working = item.shownState === "working";
  const checklists = linked.map((id) => ({ id, steps: steps[id] })).filter((entry): entry is { id: string; steps: readonly TaskStep[] } => Boolean(entry.steps?.length));
  const expandable = checklists.length > 0;
  const task = linked.length > 0 ? tasks.find((entry) => entry.id === linked[0]) : undefined;
  const line = working
    ? // With a checklist, the step it's on; between steps, nothing (the checklist is the plan).
      expandable
      ? currentStepText(checklists[0]?.steps)
      : (task?.statusText ? plainLine(task.statusText) || item.shownNote : item.shownNote)
    : item.shownNote;
  // Open, the checklist says what the line said.
  const lineShown = Boolean(line) && !(expanded && line && inChecklists(line, checklists));
  const target = focusTargetFor(item, messages);
  const openFocus = target
    ? () => {
        openConversationFocus({ conversationId, root: target, title: item.title });
        onNavigate?.();
      }
    : undefined;
  const toggle = () => onToggle(item.id, !expanded);
  // With nowhere to open, pressing the row unfolds its checklist like the chevron does.
  const primary = openFocus ?? (expandable ? toggle : undefined);
  // Lit by the pointer, or by focus only when it's visible (the keyboard's): the menu focuses its first
  // row when it opens, which must not look picked.
  const lit = hovered || focused;
  const keyboardFocus = (on: boolean, visible: boolean) => setFocused(on && visible);
  const active = working || dot;
  const icon: ReactNode = working ? (
    <Icon icon={STATUS_GLYPHS.working} size={s.icon} color={t.c.textStrong} spin={1.4} />
  ) : item.shownState === "done" ? (
    <Icon icon={STATUS_GLYPHS.done} size={s.icon} color={t.c.textWeak} opacity={0.8} />
  ) : dot ? (
    <box w={s.dot} h={s.dot} radius={s.dot / 2} fill={t.c.interactive} />
  ) : (
    <Icon icon={STATUS_GLYPHS.parked} size={s.icon} color={t.c.textWeak} opacity={0.55} />
  );
  const lineH = Math.round(s.title * 1.35);
  return (
    <col minW={0} enter={ROW_ENTER} exit={ROW_EXIT}>
      <row align="start" minW={0} radius={s.radius} mx={-s.rowPx} fill={lit ? l.hover : undefined} motion={{ dur: 0.12 }} onHover={setHovered}>
        <row
          role={primary ? "button" : undefined}
          focusable={Boolean(primary)}
          label={item.title}
          expanded={expandable && !openFocus ? expanded : undefined}
          align="start"
          gap={s.rowGap}
          grow={1}
          minW={0}
          py={s.rowPy}
          pl={s.rowPx}
          pr={expandable ? s.chevron + 8 : s.rowPx + 2}
          radius={s.radius}
          focusRing={{ width: 0, color: "transparent" }}
          onFocus={keyboardFocus}
          onPress={primary}
        >
          <box w={s.iconBox} h={lineH} center shrink={false} inert>
            {icon}
          </box>
          <col grow={1} minW={0}>
            <text {...rowText} weight={active ? 500 : 400} color={lit || active ? t.c.textStrong : t.c.textBase} nowrap truncate minW={0}>
              {item.title}
            </text>
            <Reveal open={lineShown}>
              <text {...text.meta} color={t.c.textWeak} pt={2} nowrap truncate minW={0}>
                {line}
              </text>
            </Reveal>
          </col>
        </row>
        {expandable ? <ExpandChevron label={item.title} open={expanded} shown={lit || expanded} onToggle={toggle} onFocus={keyboardFocus} top={Math.max(2, Math.round(s.rowPy + lineH / 2 - s.chevron / 2))} /> : null}
      </row>
      {expandable ? (
        <Reveal open={expanded}>
          <col gap={8} pt={2} pb={s.rowPy} pl={s.iconBox + s.rowGap} minW={0}>
            {checklists.map((entry) => (
              <StepChecklist key={entry.id} steps={entry.steps} />
            ))}
          </col>
        </Reveal>
      ) : null}
    </col>
  );
});

/** The control that unfolds a row's detail: a down chevron that turns up when open. */
export function ExpandChevron({
  label,
  open,
  shown,
  onToggle,
  onFocus,
  top = 4,
}: {
  label: string;
  open: boolean;
  /** Lit (hovered, focused or open) rather than resting. */
  shown: boolean;
  onToggle: () => void;
  onFocus?: (focused: boolean, visible: boolean) => void;
  /** Its distance from the row's top, centring it on the title's line. */
  top?: number;
}) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  return (
    <box
      role="button"
      focusable
      label={`${label} — ${open ? "collapse" : "expand"}`}
      expanded={open}
      absolute={{ right: 4, top }}
      w={s.chevron}
      h={s.chevron}
      radius={s.radius - 1}
      center
      opacity={shown ? 0.95 : 0.45}
      hoverFill={l.hover}
      motion={{ dur: 0.12 }}
      onFocus={onFocus}
      onPress={onToggle}
    >
      <box rotate={open ? Math.PI : 0} motion={{ dur: REVEAL_S }}>
        <Icon icon={Icons.stella.ChevronDown} size={s.chevronIcon} strokeWidth={1.5} color={t.c.textWeak} />
      </box>
    </box>
  );
}

/** A fold that counts what it holds ("Older · 3"), sliding open in place. */
export function BoardFold({ label, open, onToggle, children }: { label: string; open: boolean; onToggle: () => void; children?: ReactNode }) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  return (
    <col minW={0}>
      <row role="button" focusable label={label} expanded={open} align="center" gap={4} py={s.rowPy - 1} px={s.rowPx} mx={-s.rowPx} radius={s.radius} hoverFill={l.hover} motion={{ dur: 0.12 }} onPress={onToggle} hoverGroup selfAlign="start">
        <text {...text.label} color={t.c.textWeak} hoverColor={t.c.textStrong} nowrap>
          {label}
        </text>
        <box rotate={open ? Math.PI : 0} motion={{ dur: REVEAL_S }}>
          <Icon icon={Icons.stella.ChevronDown} size={s.label} strokeWidth={1.5} color={t.c.textWeak} />
        </box>
      </row>
      <Reveal open={open}>
        <col gap={2} minW={0}>
          {children}
        </col>
      </Reveal>
    </col>
  );
}
