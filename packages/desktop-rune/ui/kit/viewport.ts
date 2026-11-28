import { useRef, useSyncExternalStore } from "react";

const subscribe = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};
const stayStill = () => () => {};

/**
 * A value read from the window's size, rendering its component again only when that value changes:
 * `useViewport((w) => w <= 820)` renders on crossing 820px, not on every step of a live resize.
 * Reading `window.innerWidth` while rendering instead goes stale under a memoized parent.
 * While `active` is false (a closed popover) it keeps its last value and ignores resizes.
 */
export function useViewport<T extends string | number | boolean | null>(select: (width: number, height: number) => T, active = true): T {
  const last = useRef<{ value: T } | null>(null);
  const value = useSyncExternalStore(active ? subscribe : stayStill, () =>
    active || !last.current ? select(window.innerWidth, window.innerHeight) : last.current.value,
  );
  last.current = { value };
  return value;
}
