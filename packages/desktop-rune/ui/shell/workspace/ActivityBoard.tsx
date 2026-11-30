import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  currentStepText,
  mergeBoardTaskStatus,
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
import { fontSize, look, useTokens } from "../../theme";
import { META_TEXT, ROW_TEXT, stripLook, useInheritedLook } from "./activity-rows";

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
  return (
    <row minH={18} mt={first ? 0 : 10} mb={2} align="center">
      <text {...look(fontSize.xs, 600, { lh: 1.35, em: 0.01 })} color={t.c.textWeak} nowrap truncate>
        {label}
      </text>
    </row>
  );
}

const STEP_ICON: Record<TaskStep["status"], IconData> = {
  done: Icons.stella.CheckCircle2,
  in_progress: Icons.stella.CircleDot,
  pending: Icons.stella.Circle,
  skipped: Icons.stella.Minus,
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
  const rowText = useInheritedLook(look(fontSize.sm, 400, { lh: 1.35 }));
  return (
    <col role="list" label="Steps" gap={4} minW={0}>
      {steps.map((step) => {
        const running = step.status === "in_progress";
        const quiet = step.status === "pending" || step.status === "skipped";
        const outcome = step.status === "done" ? stepOutcomeShown(step) : undefined;
        return (
          <row key={step.key} gap={8} align="start" minW={0}>
            <box w={14} h={Math.round(fontSize.sm * 1.35)} center shrink={false} inert>
              <Icon icon={STEP_ICON[step.status]} size={13} strokeWidth={2} color={running ? t.c.interactive : t.c.textWeak} />
            </box>
            <col grow={1} minW={0} gap={1}>
              <text {...rowText} weight={running ? 500 : 400} color={quiet ? t.c.textWeak : t.c.textBase} maxLines={2} truncate>
                {running && step.activeForm ? step.activeForm : step.subject}
              </text>
              {outcome ? (
                <text {...META_TEXT} color={t.c.textWeak} maxLines={2} truncate>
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
  lists.some((list) => list.steps.some((step) => step.subject === line || step.activeForm === line || step.outcome === line));

/**
 * One topic on the board: its title and one line (the step it's on, its outcome or its open
 * question). A topic with a checklist opens it in place on press, and its arrow opens the topic in
 * focus; any other opens in focus on press. Focus is the overlay over the chat, never a scroll.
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
  const rowText = useInheritedLook(ROW_TEXT);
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
      : (task?.statusText?.trim() ?? item.shownNote)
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
  const primary = expandable ? () => onToggle(item.id, !expanded) : openFocus;
  const lit = hovered || focused;
  const icon: ReactNode = working ? (
    <Icon icon={Icons.stella.CircleDot} size={15} strokeWidth={2} color={t.c.textStrong} />
  ) : item.shownState === "done" ? (
    <Icon icon={Icons.stella.CheckCircle2} size={15} strokeWidth={2} color={t.c.textBase} />
  ) : dot ? (
    <box w={6} h={6} radius={3} fill={t.c.interactive} />
  ) : null;
  const lineH = Math.round(fontSize.base * 1.35);
  return (
    <col minW={0} enter={ROW_ENTER} exit={ROW_EXIT} title={item.title}>
      <row align="start" minW={0} radius={6} mx={-6} fill={lit ? l.hover : undefined} motion={{ dur: 0.12 }} onHover={setHovered} onFocusWithin={setFocused}>
        <row
          role={primary ? "button" : undefined}
          focusable={Boolean(primary)}
          label={item.title}
          expanded={expandable ? expanded : undefined}
          align="start"
          gap={8}
          grow={1}
          minW={0}
          py={4}
          pl={6}
          pr={expandable && target ? 30 : 6}
          radius={6}
          focusRing={{ width: 0, color: "transparent" }}
          onPress={primary}
        >
          <box w={15} h={lineH} center shrink={false} inert>
            {icon}
          </box>
          <col grow={1} minW={0}>
            <text {...rowText} weight={500} color={lit ? t.c.textStrong : t.c.textBase} nowrap truncate minW={0}>
              {item.title}
            </text>
            <Reveal open={lineShown}>
              <text {...META_TEXT} color={t.c.textWeak} pt={1} nowrap truncate minW={0}>
                {line}
              </text>
            </Reveal>
          </col>
          {expandable && !target ? (
            <box w={15} h={lineH} center shrink={false} inert opacity={lit || expanded ? 1 : 0} motion={{ dur: 0.12 }}>
              <box rotate={expanded ? Math.PI / 2 : 0} motion={{ dur: REVEAL_S }}>
                <Icon icon={Icons.stella.ChevronRight} size={13} strokeWidth={2} color={t.c.textWeak} />
              </box>
            </box>
          ) : !expandable && target ? (
            <box w={15} h={lineH} center shrink={false} inert opacity={lit ? 1 : 0} motion={{ dur: 0.12 }}>
              <Icon icon={Icons.stella.ArrowRight} size={13} strokeWidth={2} color={t.c.textWeak} />
            </box>
          ) : null}
        </row>
        {expandable && target ? (
          <box
            role="button"
            focusable
            label={`Open ${item.title}`}
            absolute={{ right: 3, top: 3 }}
            w={24}
            h={24}
            radius={5}
            center
            opacity={lit || expanded ? 1 : 0}
            hoverFill={l.hover}
            motion={{ dur: 0.12 }}
            onPress={openFocus}
            hoverGroup
          >
            <Icon icon={Icons.stella.ArrowRight} size={13} strokeWidth={2} color={t.c.textWeak} />
          </box>
        ) : null}
      </row>
      {expandable ? (
        <Reveal open={expanded}>
          <col gap={8} pt={4} pb={6} pl={23} minW={0}>
            {checklists.map((entry) => (
              <StepChecklist key={entry.id} steps={entry.steps} />
            ))}
          </col>
        </Reveal>
      ) : null}
    </col>
  );
});

/** A fold that counts what it holds ("Older · 3"), sliding open in place. */
export function BoardFold({ label, open, onToggle, children }: { label: string; open: boolean; onToggle: () => void; children?: ReactNode }) {
  const t = useTokens();
  const l = stripLook(t);
  return (
    <col minW={0}>
      <row role="button" focusable label={label} expanded={open} align="center" gap={4} py={4} px={6} mx={-6} radius={6} hoverFill={l.hover} motion={{ dur: 0.12 }} onPress={onToggle} hoverGroup selfAlign="start">
        <text {...look(fontSize.xs, 500, { lh: 1.35 })} color={t.c.textWeak} hoverColor={t.c.textStrong} nowrap>
          {label}
        </text>
        <box rotate={open ? Math.PI / 2 : 0} motion={{ dur: REVEAL_S }}>
          <Icon icon={Icons.stella.ChevronRight} size={12} strokeWidth={2} color={t.c.textWeak} />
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
