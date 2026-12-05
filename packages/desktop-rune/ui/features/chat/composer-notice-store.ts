import { useCallback, useSyncExternalStore } from "react";
import { showToast, type ToastOptions } from "@/kit/compat";
import type { ConnectPlanNoticeState } from "@/features/chat/connect-plan/connect-plan-types";

export type ComposerNoticeKind = "sign-in" | "upgrade" | "limit" | "provider" | "setup";

export type ComposerNoticeAction = {
  label: string;
  onClick: () => void;
};

export type ComposerNotice = {
  id: string;
  conversationId: string | null;
  kind: ComposerNoticeKind;
  title: string;
  description?: string;
  action?: ComposerNoticeAction;
  secondaryAction?: ComposerNoticeAction;
  claudeSignIn?: { email?: string; place?: "cloud"; continues?: boolean; dismissKey?: string };
  connectPlan?: ConnectPlanNoticeState;
  /**
   * Standing state with an action of its own (a paused turn's Resume): a newer notice in the
   * conversation shows over it instead of replacing it, and closing that one shows it again. It
   * leaves only by its own id (dismissed, or replaced by a notice with the same id).
   */
  sticky?: true;
  /** The person closed it (its close button): what it was holding for them is let go. Not called when an action or the app dismisses it. */
  onClose?: () => void;
};

export type ComposerNoticeInput = Omit<ComposerNotice, "id"> & {
  id?: string;
};

export const VOICE_FAILURE_NOTICE_ID = "voice-session-failure";

let notices: ComposerNotice[] = [];
const listeners = new Set<() => void>();
let mountedSurfaces = 0;
let nextId = 0;

const emitChange = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const showComposerNotice = (input: ComposerNoticeInput): string => {
  const id = input.id ?? `composer-notice-${++nextId}`;
  const next: ComposerNotice = { ...input, id };
  // A conversation shows one notice at a time: a new one replaces the others there, except sticky
  // ones, which wait under it.
  notices = [
    ...notices.filter(
      (entry) => entry.id !== id && (entry.sticky || entry.conversationId !== input.conversationId),
    ),
    next,
  ];
  emitChange();
  return id;
};

export const dismissComposerNotice = (id: string): void => {
  if (!notices.some((entry) => entry.id === id)) return;
  notices = notices.filter((entry) => entry.id !== id);
  emitChange();
};

export const clearComposerNotices = (
  conversationId: string | null | undefined,
  keep?: (notice: ComposerNotice) => boolean,
): void => {
  const remaining = notices.filter(
    (entry) =>
      keep?.(entry) ||
      (entry.conversationId !== null &&
        entry.conversationId !== (conversationId ?? null)),
  );
  if (remaining.length === notices.length) return;
  notices = remaining;
  emitChange();
};

export const selectComposerNotice = (
  entries: readonly ComposerNotice[],
  conversationId: string | null | undefined,
): ComposerNotice | null => {
  // The newest shows; an older sticky one shows again once the notices over it close.
  const scoped = conversationId
    ? entries.findLast((entry) => entry.conversationId === conversationId)
    : undefined;
  if (scoped) return scoped;
  return entries.findLast((entry) => entry.conversationId === null) ?? null;
};

export const useComposerNotice = (
  conversationId: string | null | undefined,
): ComposerNotice | null => {
  const getScopedSnapshot = useCallback(
    () => selectComposerNotice(notices, conversationId),
    [conversationId],
  );
  return useSyncExternalStore(subscribe, getScopedSnapshot, getScopedSnapshot);
};

export const registerComposerNoticeSurface = (): (() => void) => {
  mountedSurfaces += 1;
  return () => {
    mountedSurfaces = Math.max(0, mountedSurfaces - 1);
  };
};

export const hasComposerNoticeSurface = (): boolean => mountedSurfaces > 0;

export const presentComposerNotice = (
  notice: ComposerNoticeInput,
  fallback?: ToastOptions,
): void => {
  if (hasComposerNoticeSurface()) {
    showComposerNotice(notice);
    return;
  }
  showToast(
    fallback ?? {
      title: notice.title,
      description: notice.description,
      variant: "error",
      duration: 8000,
      action: notice.action,
      secondaryAction: notice.secondaryAction,
    },
  );
};
