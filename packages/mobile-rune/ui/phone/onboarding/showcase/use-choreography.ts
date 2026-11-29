import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Cue } from "./chapters";

export type Has = (cue: string) => boolean;

/** Plays a chapter's cues on its timeline while `playing`, picking up where a pause left it. */
export function useChoreography({ cues, playing, startAt = 0, onDone }: { cues: readonly Cue[]; playing: boolean; startAt?: number; onDone: () => void }): Has {
  const [reached, setReached] = useState(-1);
  const elapsedRef = useRef(startAt);
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    if (!playing || doneRef.current) return;
    const startedAt = performance.now() - elapsedRef.current;
    const timers: ReturnType<typeof setTimeout>[] = [];
    cues.forEach((cue, index) => {
      const delay = cue.at - elapsedRef.current;
      if (delay < 0) return;
      timers.push(
        setTimeout(() => {
          setReached((previous) => Math.max(previous, index));
          if (index === cues.length - 1) {
            doneRef.current = true;
            onDoneRef.current();
          }
        }, delay),
      );
    });
    return () => {
      for (const timer of timers) clearTimeout(timer);
      elapsedRef.current = performance.now() - startedAt;
    };
  }, [cues, playing]);

  const indexById = useMemo(() => new Map(cues.map((cue, index) => [cue.id, index])), [cues]);

  return useCallback(
    (id: string) => {
      const index = indexById.get(id);
      return index !== undefined && index <= reached;
    },
    [indexById, reached],
  );
}
