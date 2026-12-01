/// <reference path="./natives.d.ts" />
// Messages the React Native app (the one this app replaced in place) still had waiting for a paired
// computer: its per-computer outboxes, which name no account or conversation, so they can't become
// outbox entries the way its messages to Stella do (js/legacy-import.ts). android/…/LegacyMigration.kt
// moves them here before the JS starts, with their picked files copied into the app's own folder.
// They are not sent by themselves: the phone shows them above the composer, and each is put back in
// the composer to send, or discarded. A handled one is remembered so a later migration run never adds it again.

export type LegacyUnsentAttachment = { name: string; kind: "image" | "file"; path?: string };

export type LegacyUnsent = {
  id: string;
  to: "computer";
  computerId: string;
  text: string;
  createdAt: number;
  attachments: LegacyUnsentAttachment[];
  /** Set when the earlier app had already given up on it (refused, or no network). */
  failed?: string;
};

const KEY = "stella-mobile.legacy-unsent.v1";
const HANDLED_KEY = "stella-mobile.legacy-unsent.handled.v1";

const parse = (raw: string | null): LegacyUnsent[] => {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter((item): item is LegacyUnsent => !!item && typeof item === "object" && typeof (item as LegacyUnsent).id === "string" && typeof (item as LegacyUnsent).text === "string").map((item) => ({ ...item, attachments: Array.isArray(item.attachments) ? item.attachments : [] }));
  } catch {
    return [];
  }
};

let items: LegacyUnsent[] = parse(__native.storageGet(KEY));
const listeners = new Set<() => void>();

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

/** Takes one off the list for good: its id is kept as handled, and with `dropFiles` its copied files go too. */
function settle(id: string, dropFiles: boolean) {
  const item = items.find((entry) => entry.id === id);
  if (!item) return;
  let handled: string[] = [];
  try {
    const raw = JSON.parse(__native.storageGet(HANDLED_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) handled = raw.filter((x): x is string => typeof x === "string");
  } catch {}
  if (!handled.includes(id)) __native.storageSet(HANDLED_KEY, JSON.stringify([...handled, id]));
  items = items.filter((entry) => entry.id !== id);
  if (items.length > 0) __native.storageSet(KEY, JSON.stringify(items));
  else __native.storageRemove(KEY);
  if (dropFiles) {
    for (const file of item.attachments) {
      if (!file.path) continue;
      __native.removeFile(file.path);
      __native.removeFile(parentOf(file.path));
    }
  }
  for (const listener of listeners) listener();
}

export const legacyUnsent = {
  list: (): readonly LegacyUnsent[] => items,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** The files of `item` still on the phone, to attach again. */
  files: (item: LegacyUnsent): string[] => item.attachments.flatMap((file) => (file.path && __native.fileSize(file.path) > 0 ? [file.path] : [])),
  /** Put back in the composer: the files stay until that send has them (the attachment store removes them after). */
  putBack: (id: string) => settle(id, false),
  discard: (id: string) => settle(id, true),
};
