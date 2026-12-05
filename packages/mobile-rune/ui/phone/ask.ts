import { useCallback, useSyncExternalStore } from "react";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { engine } from "../../../desktop-rune/ui/kit/engine";
import { onPhoneEvent } from "../native/app";
import { phoneNav } from "./nav";

/** packages/mobile's startChatWith: back to the chat with `text` waiting in the composer, over any unsent draft. */
export function useStartChatWith(): (text: string) => void {
  const chat = useChatRuntime();
  const composer = chat.composer;
  return useCallback(
    (text: string) => {
      // What's already being written stays, below the suggestion (as desktop's Ask Stella does).
      const draft = composer.messageStore.getSnapshot();
      const kept = draft.trim();
      composer.setMessage(!kept ? text : kept.includes(text) ? draft : `${text}\n\n${draft}`);
      phoneNav.selectTab("chat");
      composer.requestFocus();
    },
    [composer],
  );
}

export type SheetAction = { id: string; label: string; enabled?: boolean };

/**
 * packages/mobile's ActionSheetIOS and Alert.alert: a title and a message over a few choices (one may
 * be destructive) and Cancel, as iOS's own sheet or alert. Resolves with the picked id, or null.
 */
export function phoneSheet(opts: { title?: string; message?: string; actions: SheetAction[]; destructive?: string; cancel: string; alert?: boolean }): Promise<string | null> {
  return engine.popupMenu(
    opts.actions.map((a) => ({ id: a.id, label: a.label, enabled: a.enabled })),
    { sheet: { title: opts.title, message: opts.message, destructive: opts.destructive, cancel: opts.cancel, alert: opts.alert } },
  );
}

/** Alert.alert with only an OK: a title and a message. */
export const phoneAlert = (title: string, message: string, ok: string): Promise<string | null> => phoneSheet({ title, message, actions: [], cancel: ok, alert: true });

export type PhoneMenuItem = { id: string; label: string; selected?: boolean; icon?: string; destructive?: boolean; enabled?: boolean; separatorBefore?: boolean };

/**
 * packages/mobile's NativeMenu (SwiftUI's `Menu`): the Liquid Glass menu that grows out of the
 * button drawn with `id` and sits beside it, the chosen item checked. Resolves with the picked id,
 * or null. Where the button can't be found it falls back to the sheet.
 */
export async function phoneMenu(anchor: string, items: PhoneMenuItem[], cancel: string): Promise<string | null> {
  const rect = await engine.elementRect(anchor);
  if (rect) opening = anchor;
  if (!rect) return phoneSheet({ actions: items.map((item) => ({ id: item.id, label: item.selected ? `${item.label}  ✓` : item.label, enabled: item.enabled })), cancel });
  const native = items.flatMap((item) => [
    ...(item.separatorBefore ? [{ type: "separator" as const }] : []),
    { id: item.id, label: item.label, enabled: item.enabled, selected: item.selected, icon: item.icon, destructive: item.destructive },
  ]);
  const picked = await engine.popupMenu(native, { rect });
  // A pick is answered as the menu starts to close, so the button is back from then on, whatever
  // the native side says later.
  if (menuSource === anchor) setSource(null);
  return picked;
}

// The button a native menu is out of (`phone.menuAnchor`): from the moment the menu takes its
// picture until it starts going back into it. A plain button hides itself meanwhile, so it
// disappears into the menu and comes back out of it, as SwiftUI's `Menu` label does; a glass one stays.
let opening: string | null = null;
let menuSource: string | null = null;
const sourceListeners = new Set<() => void>();
function setSource(id: string | null) {
  menuSource = id;
  for (const fn of sourceListeners) fn();
}
onPhoneEvent<{ open: boolean }>("menuAnchor", (e) => {
  const id = e.open ? opening : null;
  if (e.open) opening = null;
  setSource(id);
});
const subscribeSource = (fn: () => void) => {
  sourceListeners.add(fn);
  return () => sourceListeners.delete(fn);
};
const readSource = () => menuSource;

/** Whether the button drawn with `id` is out as an open native menu (`phoneMenu`). */
export const usePhoneMenuSource = (id: string) => useSyncExternalStore(subscribeSource, readSource, readSource) === id;
