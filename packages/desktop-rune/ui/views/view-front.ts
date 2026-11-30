// Which surface of a running view drives its windowed Lists. Every surface showing a view (its chat
// card, the panel, a second card of the same view) draws the trees one program posts, and the program
// keeps one window of rows per List: two surfaces at different scroll positions each asking for their
// own rows would move that window back and forth for ever. So only the surface in front asks: the one
// the pointer last went into while it is on screen; failing that the panel, then the newest card.
// Hidden or covered surfaces never do.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

type Surface = { target: string; panel: boolean; shown: boolean };

const surfaces = new Map<number, Surface>();
/** The surface the pointer last went into, per view run. */
const pointed = new Map<string, number>();
const listeners = new Set<() => void>();
let nextId = 0;

const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function frontOf(target: string): number | null {
  const claimed = pointed.get(target);
  if (claimed !== undefined) {
    const surface = surfaces.get(claimed);
    if (surface?.shown && surface.target === target) return claimed;
  }
  let best: number | null = null;
  for (const [id, surface] of surfaces) {
    if (surface.target !== target || !surface.shown) continue;
    const current = best === null ? null : surfaces.get(best)!;
    if (!current || (surface.panel && !current.panel) || (surface.panel === current.panel && id > best!)) best = id;
  }
  return best;
}

/**
 * Registers a surface showing the run `target` and says whether it is the one in front; `point`
 * (on the pointer going into it) puts it in front while it stays on screen.
 */
export function useViewFront(target: string, panel: boolean, shown: boolean): { front: boolean; point: () => void } {
  const [id] = useState(() => ++nextId);
  useEffect(() => {
    surfaces.set(id, { target, panel, shown });
    changed();
  }, [id, target, panel, shown]);
  useEffect(
    () => () => {
      surfaces.delete(id);
      for (const [target, owner] of pointed) if (owner === id) pointed.delete(target);
      changed();
    },
    [id],
  );
  const front = useSyncExternalStore(subscribe, () => frontOf(target) === id);
  const point = useCallback(() => {
    if (pointed.get(target) === id) return;
    pointed.set(target, id);
    changed();
  }, [id, target]);
  return { front, point };
}
