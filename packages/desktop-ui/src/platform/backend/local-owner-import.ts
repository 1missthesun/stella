import type { BackendClient } from "@stella/contracts/backend/client";
import type { IndexedView, IndexedViewSource, ViewLiveData } from "@stella/contracts/backend/view-index";
import type { ViewStorageState } from "@stella/contracts/backend/view-storage";
import type { LocalOwnerHost } from "./local-owner-transport";

const MARKS_KEY = "stella.localOwnerImport.v1";
const READ_TIMEOUT_MS = 10_000;

/** What of each view an account already took, by `<owner>\u0000<viewId>`, so an unchanged view isn't sent again. */
const readMarks = (): Record<string, string> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(MARKS_KEY) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
};

const writeMarks = (marks: Record<string, string>) => {
  try {
    localStorage.setItem(MARKS_KEY, JSON.stringify(marks));
  } catch {
    // Without storage the next sign-in sends the views again, which changes nothing they already have.
  }
};

const readLocal = <T,>(owner: LocalOwnerHost, view: string, args: unknown): Promise<T> =>
  new Promise((resolve, reject) => {
    let stop: (() => void) | null = null;
    let settled = false;
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      complete();
      queueMicrotask(() => stop?.());
    };
    const timer = setTimeout(() => finish(() => reject(new Error(`${view} did not load.`))), READ_TIMEOUT_MS);
    stop = owner.watch(view, args, (frame) =>
      finish(() => (frame.t === "value" ? resolve(frame.value as T) : reject(new Error(frame.error.message)))),
    );
    if (settled) stop();
  });

const running = new Set<string>();

/**
 * An account signing in on a computer that kept its own store takes the views made while no one
 * was signed in: each view's newest version and live data, and its saved values as a seed, so a
 * key the account already has keeps the account's value. Repeating it changes nothing.
 */
export const importLocalOwnerViews = async (owner: LocalOwnerHost, cloud: BackendClient, subject: string): Promise<void> => {
  if (running.has(subject)) return;
  running.add(subject);
  try {
    const views = await readLocal<IndexedView[]>(owner, "viewIndex.list", {});
    if (views.length === 0) return;
    const marks = readMarks();
    for (const listed of views) {
      const markKey = `${subject}\u0000${listed.id}`;
      const [view, live, storage] = await Promise.all([
        readLocal<IndexedViewSource | null>(owner, "viewIndex.get", { id: listed.id }),
        readLocal<ViewLiveData | null>(owner, "viewIndex.data", { id: listed.id }),
        readLocal<ViewStorageState>(owner, "viewStorage.get", { viewId: listed.id }),
      ]);
      if (!view) continue;
      const mark = `${view.version}:${live?.dataAt ?? 0}:${storage.seq}`;
      if (marks[markKey] === mark) continue;
      await cloud.call("viewIndex.record", {
        conversationId: view.conversationId,
        filePath: view.filePath,
        slug: view.slug,
        title: view.title,
        source: view.source,
        ...(view.data !== undefined ? { data: view.data } : {}),
        createdAt: view.updatedAt,
        kind: view.kind,
      });
      if (live) {
        await cloud.call("viewIndex.setData", {
          conversationId: view.conversationId,
          slug: view.slug,
          data: live.data,
          createdAt: live.dataAt,
        });
      }
      const seed = Object.entries(storage.values).map(([key, value]) => ({ key, value }));
      if (seed.length > 0) {
        await cloud.call("viewStorage.write", { viewId: listed.id, changes: [], seed, owner: subject });
      }
      marks[markKey] = mark;
      writeMarks(marks);
    }
  } finally {
    running.delete(subject);
  }
};
