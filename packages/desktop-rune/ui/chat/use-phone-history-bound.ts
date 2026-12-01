import { useEffect, useRef } from "react";
import type { ChatScrollFlagStore } from "@/features/chat/chat-scroll-flags";
import type { HistoryBound } from "@/features/cloud/history-bound";
import { fileViewer } from "@/features/workspace-display/file-viewer-store";
import type { ChatColumnScroll } from "@/features/chat/chat-column-types";
import { onPhone } from "../shell/phone";

/** A phone at the chat's end keeps ~10-15 screens of instant scrollback and trims once grown past ~1.5x fresh open. */
const PHONE_HISTORY_BOUND: HistoryBound = { keep: 160, above: 320, minReleased: 100, settled: 100 };
/** How long the chat rests at its end (no finger, no fling, not rising) before older history goes. */
const QUIET_MS = 1_500;

/**
 * On a phone, the history read back or grown past `PHONE_HISTORY_BOUND` goes again while the reader
 * is at the chat's end: when a reply finishes, the list comes back to its end, more arrives while
 * it rests there, or the app goes to the background. Never during a touch, a fling or a rise,
 * while older history loads or a reply streams, or while a viewer is open.
 */
export function usePhoneHistoryBound({
  bound,
  flags,
  list,
  streaming,
  loadingOlder,
  shown,
}: {
  bound: ((bound: HistoryBound) => void) | undefined;
  flags: ChatScrollFlagStore;
  list: ChatColumnScroll["list"];
  streaming: boolean;
  loadingOlder: boolean;
  /** What the chat shows now: it changes whenever history arrives, which is when the bound may have been passed. */
  shown: unknown;
}) {
  const live = useRef({ bound, streaming, loadingOlder });
  live.current = { bound, streaming, loadingOlder };
  const scheduleRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!onPhone()) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busyAt = performance.now();
    const restingAtEnd = () => {
      const f = flags.get();
      return (
        f.isAtBottom &&
        f.isFollowingLatest &&
        !f.isUserScrolling &&
        (list.ref.current?.getState().isAtEnd ?? false) &&
        fileViewer.getSnapshot().fileId === null
      );
    };
    const release = () => {
      const { bound: boundHistory, loadingOlder } = live.current;
      if (boundHistory && !loadingOlder) boundHistory(PHONE_HISTORY_BOUND);
    };
    const attempt = () => {
      timer = null;
      if (live.current.streaming || !restingAtEnd()) return;
      const rest = QUIET_MS - (performance.now() - busyAt);
      if (rest > 1) {
        timer = setTimeout(attempt, rest);
        return;
      }
      release();
    };
    const schedule = () => {
      if (!timer) timer = setTimeout(attempt, QUIET_MS);
    };
    scheduleRef.current = schedule;
    const unsubscribe = flags.subscribe(() => {
      const f = flags.get();
      if (f.isUserScrolling || !f.isAtBottom) busyAt = performance.now();
      else schedule();
    });
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && restingAtEnd()) release();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      scheduleRef.current = null;
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer) clearTimeout(timer);
    };
  }, [flags, list]);

  // A reply ending, or older history finishing loading (a release skipped meanwhile has nothing
  // else to look again), both mean the bound may apply now.
  useEffect(() => {
    if (!streaming && !loadingOlder) scheduleRef.current?.();
  }, [streaming, loadingOlder]);

  // Records that arrive while the chat already rests at its end (a task's report, a message from
  // another device) change no scroll flag and end no reply, so nothing else would look again.
  useEffect(() => {
    scheduleRef.current?.();
  }, [shown]);
}
