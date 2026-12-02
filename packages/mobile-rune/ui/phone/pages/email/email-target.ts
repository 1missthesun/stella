// The email item a notification or the Inbox opened (ui/native/push.ts, js/replace/ui/shell/workspace/open-email.ts):
// the Apps tab opens Email for it, and Email expands that item and scrolls to it once its list has it.
// With no item, it only opens Email, and the Apps tab clears it.
import { useSyncExternalStore } from "react";

let target: { itemId: string | null } | null = null;
const listeners = new Set<() => void>();

const set = (next: typeof target) => {
  target = next;
  for (const l of listeners) l();
};

export const emailTarget = {
  open: (itemId: string | null) => set({ itemId }),
  /** The item is on screen (or the page gave up on it). */
  done: (itemId: string | null) => {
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
