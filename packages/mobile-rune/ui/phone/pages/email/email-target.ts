// The email item a notification opened (ui/native/push.ts): the Apps tab opens Email for it, and
// Email expands that item and scrolls to it once its list has it.
import { useSyncExternalStore } from "react";

let target: { itemId: string } | null = null;
const listeners = new Set<() => void>();

const set = (next: typeof target) => {
  target = next;
  for (const l of listeners) l();
};

export const emailTarget = {
  open: (itemId: string) => set({ itemId }),
  /** The item is on screen (or the page gave up on it). */
  done: (itemId: string) => {
    if (target?.itemId === itemId) set(null);
  },
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const read = () => target;

export const useEmailTarget = () => useSyncExternalStore(subscribe, read, read);
