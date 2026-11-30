import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  presentBoard,
  stepsSummary,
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
    for (const task of tasks) known[task.id] = { ...snapshot.tasks[task.id], ...boardTaskStatus(task) };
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

/** The loaded message the item came up in (`#seq`), for opening it in focus. */
const messageForSeq = (messages: readonly MessageRecord[], seq: number | undefined): MessageRecord | undefined =>
  seq === undefined ? undefined : messages.find((message) => message.sequence === seq);

/** Opens an item in the focus overlay over the chat: its message, else its first task; never scrolls the chat. */
export const focusTargetFor = (
  item: PresentedBoardItem,
  messages: readonly MessageRecord[],
): { kind: "message"; id: string } | { kind: "agent"; threadId: string } | undefined => {
  const message = messageForSeq(messages, item.seq);
  if (message) return { kind: "message", id: message._id };
  const task = item.tasks?.[0];
  return task ? { kind: "agent", threadId: task } : undefined;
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

/** "2 working · 1 needs you": the board's counts over its sections. */
export function BoardHeader({ text }: { text: string }) {
  const t = useTokens();
  return (
    <row minH={20} mb={6} align="center">
      <text {...look(fontSize.sm, 600, { lh: 1.35 })} color={t.c.textStrong} nowrap truncate>
        {text}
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

/** A task's step checklist: what's done (with its outcome), what runs now, what's left. */
export const StepChecklist = memo(function StepChecklist({ steps }: { steps: readonly TaskStep[] }) {
  const t = useTokens();
  const rowText = useInheritedLook(look(fontSize.sm, 400, { lh: 1.35 }));
  return (
    <col role="list" label="Steps" gap={5} minW={0}>
      {steps.map((step) => {
        const running = step.status === "in_progress";
        const quiet = step.status === "pending" || step.status === "skipped";
        return (
          <row key={step.key} gap={8} align="start" minW={0}>
            <box w={14} h={Math.round(fontSize.sm * 1.35)} center shrink={false} inert>
              <Icon icon={STEP_ICON[step.status]} size={13} strokeWidth={2} color={running ? t.c.interactive : t.c.textWeak} />
            </box>
            <col grow={1} minW={0} gap={1}>
              <text {...rowText} weight={running ? 500 : 400} color={quiet ? t.c.textWeak : t.c.textBase} maxLines={2} truncate>
                {running && step.activeForm ? step.activeForm : step.subject}
              </text>
              {step.outcome ? (
                <text {...META_TEXT} color={t.c.textWeak} maxLines={2} truncate>
                  {step.outcome}
                </text>
              ) : null}
            </col>
          </row>
        );
      })}
    </col>
  );
});


function ActionRow({ icon, label, onPress }: { icon: IconData; label: string; onPress: () => void }) {
  const t = useTokens();
  const l = stripLook(t);
  return (
    <row role="button" focusable label={label} align="center" gap={6} py={3} px={6} mx={-6} radius={6} hoverFill={l.hover} focusFill={l.hover} motion={{ dur: 0.12 }} onPress={onPress} hoverGroup selfAlign="start">
      <Icon icon={icon} size={13} strokeWidth={2} color={t.c.interactive} />
      <text {...look(fontSize.sm, 500, { lh: 1.35 })} color={t.c.interactive} nowrap>
        {label}
      </text>
    </row>
  );
}

/**
 * One topic on the board. Pressing it opens its detail: the note in full, the checklists of its
 * tasks, and a way into the conversation focused on it (the overlay, never a scroll of the chat).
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
  const linked = item.tasks ?? [];
  const working = item.shownState === "working";
  const firstSteps = linked.map((id) => steps[id]).find((list) => list && list.length > 0);
  const task = linked.length > 0 ? tasks.find((entry) => entry.id === linked[0]) : undefined;
  const line = working ? (stepsSummary(firstSteps) ?? task?.statusText?.trim() ?? item.shownNote) : item.shownNote;
  const target = focusTargetFor(item, messages);
  const open = (root: { kind: "message"; id: string } | { kind: "agent"; threadId: string }) => {
    openConversationFocus({ conversationId, root, title: item.title });
    onNavigate?.();
  };
  const checklists = linked.map((id) => ({ id, steps: steps[id] })).filter((entry): entry is { id: string; steps: readonly TaskStep[] } => Boolean(entry.steps?.length));
  const icon: ReactNode = working ? (
    <Icon icon={Icons.stella.CircleDot} size={15} strokeWidth={2} color={t.c.textStrong} />
  ) : item.shownState === "done" ? (
    <Icon icon={Icons.stella.CheckCircle2} size={15} strokeWidth={2} color={t.c.textBase} />
  ) : dot ? (
    <box w={6} h={6} radius={3} fill={t.c.interactive} />
  ) : null;
  return (
    <col minW={0} enter={ROW_ENTER} exit={ROW_EXIT} title={item.title}>
      <row
        role="button"
        focusable
        label={item.title}
        expanded={expanded}
        align="start"
        gap={8}
        minW={0}
        py={5}
        px={6}
        mx={-6}
        radius={6}
        fill={hovered ? l.hover : undefined}
        focusFill={l.hover}
        motion={{ dur: 0.12 }}
        onHover={setHovered}
        onPress={() => onToggle(item.id, !expanded)}
      >
        <box w={15} h={Math.round(fontSize.base * 1.35)} center shrink={false} inert>
          {icon}
        </box>
        <col grow={1} minW={0} gap={1}>
          <text {...rowText} weight={500} color={hovered ? t.c.textStrong : t.c.textBase} nowrap truncate minW={0}>
            {item.title}
          </text>
          {line ? (
            <text {...META_TEXT} color={t.c.textWeak} maxLines={expanded ? 4 : 1} truncate>
              {line}
            </text>
          ) : null}
        </col>
        <box w={15} h={Math.round(fontSize.base * 1.35)} center shrink={false} inert opacity={hovered || expanded ? 1 : 0}>
          <box rotate={expanded ? Math.PI / 2 : 0} motion={{ dur: 0.12 }}>
            <Icon icon={Icons.stella.ChevronRight} size={13} strokeWidth={2} color={t.c.textWeak} />
          </box>
        </box>
      </row>
      {expanded ? (
        <col gap={8} mt={2} mb={4} pl={23} enter={{ opacity: 0, dur: 0.18 }} exit={{ opacity: 0, dur: 0.12 }}>
          {working && item.shownNote && line !== item.shownNote ? (
            <text {...META_TEXT} color={t.c.textWeak} maxLines={4} truncate>
              {item.shownNote}
            </text>
          ) : null}
          {checklists.map((entry) => (
            <StepChecklist key={entry.id} steps={entry.steps} />
          ))}
          {target ? (
            <ActionRow
              icon={target.kind === "message" ? Icons.stella.Reply : Icons.stella.MessageSquare}
              label={target.kind === "message" ? `Open message #${item.seq}` : "Open task"}
              onPress={() => open(target)}
            />
          ) : null}
          {target?.kind === "message" && linked.length > 0 ? (
            <ActionRow icon={Icons.stella.MessageSquare} label="Open task" onPress={() => open({ kind: "agent", threadId: linked[0]! })} />
          ) : null}
        </col>
      ) : null}
    </col>
  );
});

/** A fold that counts what it holds ("Older · 3"), expanding in place. */
export function BoardFold({ label, open, onToggle, children }: { label: string; open: boolean; onToggle: () => void; children?: ReactNode }) {
  const t = useTokens();
  const l = stripLook(t);
  return (
    <col minW={0}>
      <row role="button" focusable label={label} expanded={open} align="center" gap={4} py={4} px={6} mx={-6} radius={6} hoverFill={l.hover} motion={{ dur: 0.12 }} onPress={onToggle} hoverGroup selfAlign="start">
        <text {...look(fontSize.xs, 500, { lh: 1.35 })} color={t.c.textWeak} hoverColor={t.c.textStrong} nowrap>
          {label}
        </text>
        <box rotate={open ? Math.PI / 2 : 0} motion={{ dur: 0.12 }}>
          <Icon icon={Icons.stella.ChevronRight} size={12} strokeWidth={2} color={t.c.textWeak} />
        </box>
      </row>
      {open ? (
        <col gap={2} enter={{ opacity: 0, dur: 0.18 }}>
          {children}
        </col>
      ) : null}
    </col>
  );
}
