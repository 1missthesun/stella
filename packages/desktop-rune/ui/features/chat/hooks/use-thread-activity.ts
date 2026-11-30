import { useEffect, useMemo, useState } from "react";
import {
  getRetainedThreadActivitySnapshot,
  subscribeToThreadActivity,
  type ThreadActivitySnapshot,
} from "@/features/chat/services/thread-activity-store";
import type { DesktopThreadActivityRecord } from "@/features/chat/thread-activity-types";
import { notify, retractNotification } from "@/features/notifications/notification-store";
import { translateNow } from "@/shared/i18n/active-translator";

const EMPTY_RECORDS: DesktopThreadActivityRecord[] = [];
const EMPTY_SNAPSHOT: ThreadActivitySnapshot = {
  records: EMPTY_RECORDS,
  hasLoaded: false,
  error: null,
};
export const useThreadActivity = (
  conversationId?: string | null,
): {
  records: DesktopThreadActivityRecord[];
  isInitialLoading: boolean;
} => {
  const visitToken = useMemo(
    () => Symbol(conversationId ?? ""),
    [conversationId],
  );
  const retainedSnapshot = useMemo(
    () =>
      conversationId
        ? (getRetainedThreadActivitySnapshot(conversationId) ?? EMPTY_SNAPSHOT)
        : EMPTY_SNAPSHOT,
    [conversationId],
  );
  const [snapshotState, setSnapshotState] = useState<{
    visitToken: symbol;
    snapshot: ThreadActivitySnapshot;
  }>({ visitToken, snapshot: EMPTY_SNAPSHOT });
  useEffect(() => {
    if (!conversationId) {
      setSnapshotState({
        visitToken,
        snapshot: { records: EMPTY_RECORDS, hasLoaded: true, error: null },
      });
      return;
    }
    let cancelled = false;
    let failing = false;
    const noticeId = `load-failed:activity:${conversationId}`;
    const unsubscribe = subscribeToThreadActivity(
      conversationId,
      (snapshot) => {
        if (cancelled) return;
        setSnapshotState({ visitToken, snapshot });
        if (!snapshot.error) {
          // Loaded: a failure from before (Stella still starting, a dropped connection) is over,
          // so its notice leaves the bell's history as well as the live notices.
          if (snapshot.hasLoaded) {
            failing = false;
            retractNotification(noticeId);
          }
          return;
        }
        failing = true;
        notify({
          id: noticeId,
          kind: "problem",
          title: translateNow("shell.notifications.loadFailed.activity"),
          detail: translateNow(
            snapshot.retrying === false
              ? "shell.notifications.loadFailed.stopped"
              : "shell.notifications.loadFailed.retrying",
          ),
        });
      },
    );
    return () => {
      cancelled = true;
      unsubscribe();
      // Leaving the chat stops its retries, so "Stella will try again" would no longer be true.
      if (failing) retractNotification(noticeId);
    };
  }, [conversationId, visitToken]);
  const activeSnapshot =
    snapshotState.visitToken === visitToken
      ? snapshotState.snapshot
      : retainedSnapshot;
  return {
    records: activeSnapshot.records,
    isInitialLoading:
      Boolean(conversationId) &&
      !activeSnapshot.hasLoaded &&
      activeSnapshot.records.length === 0,
  };
};
