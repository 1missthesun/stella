import { memo, useEffect, useState, type ReactNode } from "react";
import type { ActivitySnapshot, TaskTrace } from "@stella/contracts/backend/activity";
import { useBackendView, useLocalOwnerMode } from "@/platform/backend/use-backend-view";
import { localOwnerHost } from "@/platform/backend/local-owner-transport";
import { isPrivateConversationId } from "@/features/chat/services/chat-storage-preference";
import { deriveRunningActivityIndicatorEntries, type TaskItem } from "@/features/chat/lib/event-transforms";
import type { ActivityIndicatorEntry } from "@stella/contracts/activity-indicator";
import { Icon, Icons, type IconData } from "../../kit";
import { useTokens } from "../../theme";
import { stripLook, useActivityScale, useActivityText } from "./activity-rows";
import { ROW_GLYPHS } from "./status-glyphs";

// The parts the Activity menu draws a task with (the Open line, the row's unfold control), and what
// Activity knows of the conversation's tasks: what each is doing (`activity.get`, its line and
// trace) and the running tasks the activity pill counts.

const EMPTY_TRACE: Readonly<Record<string, TaskTrace>> = {};
const EMPTY_WORKING_ENTRIES: readonly ActivityIndicatorEntry[] = [];
const MAX_TIMEOUT_MS = 2_147_483_647;

const sameWorkingEntries = (a: readonly ActivityIndicatorEntry[], b: readonly ActivityIndicatorEntry[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.id !== b[i]!.id || a[i]!.title !== b[i]!.title) return false;
  }
  return true;
};
export type ActivityModel = {
  /** What each task is doing: its line and its trace of the last minutes, by task id. */
  trace: Readonly<Record<string, TaskTrace>>;
  /** The running tasks, as the activity pill counts and names them. */
  workingEntries: readonly ActivityIndicatorEntry[];
};

type CachedModel = { snapshot: ActivitySnapshot | undefined; tasks: readonly TaskItem[]; model: ActivityModel };

// Shared by every `useActivity` caller (top bar pill, Stella bubble, open popover, looks) so one
// commit builds the model once, and unchanged entries keep their identity.
const modelCache = new Map<string, CachedModel>();
const MAX_CACHED_CONVERSATIONS = 6;

const computeActivity = (snapshot: ActivitySnapshot | undefined, tasks: readonly TaskItem[], conversationId: string | null | undefined): ActivityModel => {
  const cacheKey = conversationId ?? "__none__";
  const prev = modelCache.get(cacheKey);
  if (prev && prev.snapshot === snapshot && prev.tasks === tasks) return prev.model;
  // An app from before the trace talks to a store that has none: the field is missing there.
  const trace = snapshot?.trace ?? EMPTY_TRACE;
  const rawEntries = deriveRunningActivityIndicatorEntries(tasks);
  const workingEntries =
    prev && sameWorkingEntries(prev.model.workingEntries, rawEntries) ? prev.model.workingEntries : rawEntries.length === 0 ? EMPTY_WORKING_ENTRIES : rawEntries;
  const model = prev && prev.model.trace === trace && prev.model.workingEntries === workingEntries ? prev.model : { trace, workingEntries };
  modelCache.delete(cacheKey);
  modelCache.set(cacheKey, { snapshot, tasks, model });
  while (modelCache.size > MAX_CACHED_CONVERSATIONS) {
    const oldest = modelCache.keys().next().value;
    if (typeof oldest !== "string") break;
    modelCache.delete(oldest);
  }
  return model;
};

/** A chat kept on this computer: its tasks' traces stay in this computer's own store, signed in or not. */
const useKeptActivity = (conversationId: string | null): ActivitySnapshot | undefined => {
  const [held, setHeld] = useState<{ conversationId: string; snapshot: ActivitySnapshot } | undefined>();
  useEffect(() => {
    const owner = conversationId ? localOwnerHost() : null;
    if (!owner || !conversationId) return;
    return owner.watch("activity.get", { conversationId }, (frame) => {
      if (frame.t === "value") setHeld({ conversationId, snapshot: frame.value as ActivitySnapshot });
    });
  }, [conversationId]);
  return held && held.conversationId === conversationId ? held.snapshot : undefined;
};

/** The conversation's running tasks and what each is doing (`activity.get`), overlaid with this device's own view of its tasks. */
export function useActivity(conversationId: string | null | undefined, tasks: readonly TaskItem[]): ActivityModel {
  const localOwnerMode = useLocalOwnerMode();
  const kept = conversationId && isPrivateConversationId(conversationId) && !localOwnerMode && localOwnerHost() ? conversationId : null;
  const view = useBackendView("activity.get", conversationId && !kept ? { conversationId } : "skip", { keepPreviousValue: true });
  const keptSnapshot = useKeptActivity(kept);
  return computeActivity(kept ? keptSnapshot : view.value, tasks, conversationId);
}
/**
 * Sleeps until wall-clock `deadlineMs` (`Date.now() >= deadlineMs`), rearming if a long delay was
 * clamped to `MAX_TIMEOUT_MS` or if a backward clock jump woke the timer early, and revalidating
 * immediately on window focus or visibility resume.
 */
export const scheduleWallDeadline = (deadlineMs: number, onDue: () => void): (() => void) => {
  let disposed = false;
  let timerId: number | null = null;

  const clear = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const arm = () => {
    if (disposed) return;
    clear();
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      onDue();
      return;
    }
    const delayMs = Math.min(MAX_TIMEOUT_MS, remaining);
    timerId = window.setTimeout(() => {
      timerId = null;
      arm();
    }, delayMs);
  };

  const handleResume = () => {
    if (disposed || document.visibilityState === "hidden") return;
    arm();
  };

  window.addEventListener("focus", handleResume);
  document.addEventListener("visibilitychange", handleResume);
  arm();

  return () => {
    disposed = true;
    clear();
    window.removeEventListener("focus", handleResume);
    document.removeEventListener("visibilitychange", handleResume);
  };
};

const REVEAL_S = 0.24;

/**
 * Content that slides open and shut under its row: its height rides `layout` from 0 to its own,
 * and it stays mounted once opened so closing animates too.
 */
export const Reveal = memo(function Reveal({ open, children }: { open: boolean; children?: ReactNode }) {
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
});
/** The Open line under an unfolded row: where its work and report are, in focus. */
export const OpenAction = memo(function OpenAction({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  return (
    <row role="button" focusable label={label} align="center" gap={5} selfAlign="start" py={3} pl={5} pr={8} ml={-5} radius={s.radius - 2} hoverFill={l.hover} motion={{ dur: 0.12 }} hoverGroup onPress={onPress}>
      <Icon icon={ROW_GLYPHS.open} size={s.chevronIcon} color={t.c.textMuted} hoverColor={t.c.textStrong} />
      <text {...text.meta} weight={500} color={t.c.textWeak} hoverColor={t.c.textStrong} nowrap>
        {label}
      </text>
    </row>
  );
});

/** One of a row's square controls at its end. */
const RowControl = memo(function RowControl({
  label,
  icon,
  iconSize,
  opacity,
  expanded,
  rotate,
  onPress,
  onFocus,
}: {
  label: string;
  icon: IconData;
  iconSize: number;
  opacity: number;
  expanded?: boolean;
  rotate?: number;
  onPress: () => void;
  onFocus?: (focused: boolean, visible: boolean) => void;
}) {
  const t = useTokens();
  const l = stripLook(t);
  const s = useActivityScale();
  const glyph = <Icon icon={icon} size={iconSize} strokeWidth={1.5} color={t.c.textMuted} hoverColor={t.c.textStrong} />;
  return (
    <box
      role="button"
      focusable
      label={label}
      expanded={expanded}
      w={s.chevron}
      h={s.chevron}
      shrink={false}
      radius={s.radius - 1}
      center
      opacity={opacity}
      hoverFill={l.hover}
      hoverGroup
      motion={{ dur: 0.12 }}
      onFocus={onFocus}
      onPress={onPress}
    >
      {rotate === undefined ? glyph : <box rotate={rotate} motion={{ dur: REVEAL_S }}>{glyph}</box>}
    </box>
  );
});

/**
 * A row's controls at its end, centred on its title's line, each in a slot of its own that the row
 * always keeps: the unfold chevron. Nothing moves on hover: `room` is the padding the row keeps for
 * the slot, so its title truncates at the same place either way, and the slot sits inside the
 * row's highlight.
 */
export function useRowControls({
  title,
  lit,
  expandable,
  expanded,
  onToggle,
  onFocus,
  top,
}: {
  title: string;
  lit: boolean;
  expandable: boolean;
  expanded: boolean;
  onToggle: () => void;
  onFocus?: (focused: boolean, visible: boolean) => void;
  top: number;
}): { node: ReactNode; room: number } {
  const s = useActivityScale();
  if (!expandable) return { node: null, room: s.rowPx + 2 };
  return {
    room: s.chevron + 8,
    node: (
      <row absolute={{ right: 4, top }} align="center">
        <RowControl
          label={`${title} — ${expanded ? "collapse" : "expand"}`}
          icon={Icons.stella.ChevronDown}
          iconSize={s.chevronIcon}
          opacity={lit || expanded ? 0.95 : 0.45}
          expanded={expanded}
          rotate={expanded ? Math.PI : 0}
          onPress={onToggle}
          onFocus={onFocus}
        />
      </row>
    ),
  };
}
