import { serverNow } from "@stella/contracts/server-clock";
import { useSyncExternalStore } from "react";
import {
  usageLimitNotice,
  type UsageLimitSummary,
} from "@stella/contracts/claude-usage-limit";
import {
  dismissComposerNotice,
  showComposerNotice,
} from "@/features/chat/composer-notice-store";

export const usageLimitCardId = (conversationId: string) => `claude-usage-limit:${conversationId}`;

export type UsageLimitCardState = {
  title: string;
  description?: string;
  resume?: () => void;
};

const RESUMED_DISMISS_MS = 3_500;
const resumedTimers = new Map<string, ReturnType<typeof setTimeout>>();

const cards = new Map<string, UsageLimitCardState>();
const listeners = new Set<() => void>();

const clearResumedTimer = (conversationId: string) => {
  const timer = resumedTimers.get(conversationId);
  if (timer) {
    clearTimeout(timer);
    resumedTimers.delete(conversationId);
  }
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Usage-limit notices live above the composer, not as chat-stream cards. */
export const useUsageLimitCard = (_conversationId: string | null | undefined): UsageLimitCardState | null => {
  useSyncExternalStore(subscribe, () => cards, () => cards);
  return null;
};

export const registerUsageLimitCardSurface = (): (() => void) => () => {};

const resetTime = (until: number) => {
  const at = new Date(until);
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === new Date().toDateString()) return time;
  const far = until - serverNow() > 6 * 24 * 60 * 60 * 1000;
  return `${at.toLocaleDateString(undefined, { weekday: "short", ...(far ? { month: "short", day: "numeric" } : {}) })} ${time}`;
};

export const presentUsageLimitPaused = (
  conversationId: string,
  summary: UsageLimitSummary,
  resume: () => Promise<unknown>,
) => {
  clearResumedTimer(conversationId);
  const notice = usageLimitNotice(summary, resetTime);
  const id = usageLimitCardId(conversationId);
  const press = () => {
    showComposerNotice({
      id,
      conversationId,
      kind: "limit",
      sticky: true,
      title: "Resuming…",
    });
    void resume().catch((error: unknown) => {
      showComposerNotice({
        id,
        conversationId,
        kind: "limit",
        sticky: true,
        title: notice.title,
        description: `Resume didn't go through: ${error instanceof Error ? error.message : String(error)}`,
        action: { label: "Resume", onClick: press },
      });
    });
  };
  showComposerNotice({
    id,
    conversationId,
    kind: "limit",
    sticky: true,
    title: notice.title,
    ...(notice.description ? { description: notice.description } : {}),
    action: { label: "Resume", onClick: press },
  });
};

export const presentUsageLimitResumed = (conversationId: string) => {
  clearResumedTimer(conversationId);
  const id = usageLimitCardId(conversationId);
  showComposerNotice({
    id,
    conversationId,
    kind: "limit",
    sticky: true,
    title: usageLimitNotice("resumed", resetTime).title,
  });
  resumedTimers.set(
    conversationId,
    setTimeout(() => {
      resumedTimers.delete(conversationId);
      dismissComposerNotice(id);
    }, RESUMED_DISMISS_MS),
  );
};

export const dismissUsageLimitCard = (conversationId: string) => {
  clearResumedTimer(conversationId);
  dismissComposerNotice(usageLimitCardId(conversationId));
};
