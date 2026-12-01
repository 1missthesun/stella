// What a computer kept in its own store while no one was signed in (views, their data and saved
// values, Drive files) goes into the first account that signs in after it was made: that account
// takes each item, and its later changes made while signed out, and no other account ever does.
// Which account took what, at which version, is kept in the store itself (`imports`), so the import
// picks up where it left off on every signed-in start until everything has reached the account, and
// Delete data, which empties the store, forgets it too.
import { BackendClient, BackendRequestError } from "@stella/contracts/backend/client";
import type { DriveFile } from "@stella/contracts/backend/drive";
import { DRIVE_VERSIONS_MAX_PATHS } from "@stella/contracts/backend/drive";
import { putSignedUpload } from "@stella/contracts/request-deadline";
import type { IndexedView, IndexedViewSource, ViewLiveData } from "@stella/contracts/backend/view-index";
import type { ViewStorageState } from "@stella/contracts/backend/view-storage";
import type { LocalOwnerHost } from "./local-owner-transport";

/** Where earlier versions kept what each account took, by `<subject>\0<viewId>` and `<subject>\1<path>`. */
const LEGACY_MARKS_KEY = "stella.localOwnerImport.v1";
const READ_TIMEOUT_MS = 10_000;
const LOCAL_DRIVE_LIMIT = 100_000;
const RETRY_FIRST_MS = 30_000;
const RETRY_MAX_MS = 15 * 60_000;
const HOST_WAIT_MS = 2_000;
const HOST_WAIT_TRIES = 30;

type Claims = Map<string, { subject: string; mark: string }>;

const viewItem = (id: string) => `view:${id}`;
const driveItem = (path: string) => `drive:${path}`;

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

const readClaims = async (owner: LocalOwnerHost): Promise<Claims> =>
  new Map((await owner.imports.list()).map((claim) => [claim.item, { subject: claim.subject, mark: claim.mark }]));

/** Takes over what earlier versions kept in this window's storage, so nothing goes to a second account. */
const adoptLegacyMarks = async (owner: LocalOwnerHost, claims: Claims): Promise<void> => {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LEGACY_MARKS_KEY);
  } catch {
    return;
  }
  if (raw === null) return;
  let marks: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") marks = parsed as Record<string, unknown>;
  } catch {
    // Unreadable: nothing to take over.
  }
  for (const [key, mark] of Object.entries(marks)) {
    if (typeof mark !== "string") continue;
    const view = key.indexOf("\u0000");
    const drive = key.indexOf("\u0001");
    const split = view > 0 ? view : drive;
    if (split <= 0) continue;
    const subject = key.slice(0, split);
    const item = view > 0 ? viewItem(key.slice(split + 1)) : driveItem(key.slice(split + 1));
    if (claims.has(item)) continue;
    if (await owner.imports.claim(item, subject, mark)) claims.set(item, { subject, mark });
  }
  try {
    localStorage.removeItem(LEGACY_MARKS_KEY);
  } catch {
    // It's only read once more.
  }
};

type Pass = {
  owner: LocalOwnerHost;
  cloud: BackendClient;
  subject: string;
  claims: Claims;
  /** False once the account signed out or another signed in: the pass stops. */
  current: () => boolean;
  /** Set when something failed that another pass soon may get past. */
  retry: boolean;
};

/** The backend asked to slow down: the pass ends and the next starts when it said. */
class SlowDown extends Error {
  constructor(readonly afterMs: number) {
    super("The account's backend asked to wait.");
  }
}

/**
 * One item's import. A failure the next try may get past (the network, the backend busy) asks
 * for another pass soon; one it won't (a refusal) waits for the next start. Either way the pass
 * goes on to the next item.
 */
const attempt = async <T,>(pass: Pass, what: string, work: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await work();
  } catch (error) {
    if (!pass.current()) throw error;
    if (error instanceof BackendRequestError && error.code === "RATE_LIMITED") throw new SlowDown(error.retryAfterMs ?? RETRY_FIRST_MS);
    console.warn(`[local-owner] ${what} didn't reach the account yet`, error);
    if (!(error instanceof BackendRequestError) || error.retryable) pass.retry = true;
    return undefined;
  }
};

/** Takes `item` for this account before copying it, so it is this account's even if the copy has to wait. */
const take = async (pass: Pass, item: string): Promise<boolean> => {
  const held = pass.claims.get(item);
  if (held) return held.subject === pass.subject;
  if (!pass.current()) throw new Error("The account changed.");
  if (!(await pass.owner.imports.claim(item, pass.subject, ""))) return false;
  pass.claims.set(item, { subject: pass.subject, mark: "" });
  return true;
};

const settle = async (pass: Pass, item: string, mark: string): Promise<void> => {
  if (!pass.current()) throw new Error("The account changed.");
  await pass.owner.imports.claim(item, pass.subject, mark);
  pass.claims.set(item, { subject: pass.subject, mark });
};

/** Each view's newest version and live data, and its saved values as a seed (a key the account already has keeps the account's value). */
const importViews = async (pass: Pass): Promise<void> => {
  const { owner, cloud, subject } = pass;
  const views = await readLocal<IndexedView[]>(owner, "viewIndex.list", {});
  for (const listed of views) {
    if (!pass.current()) return;
    const item = viewItem(listed.id);
    const held = pass.claims.get(item);
    if (held && held.subject !== subject) continue;
    await attempt(pass, `View ${listed.id}`, async () => {
      const [view, live, storage] = await Promise.all([
        readLocal<IndexedViewSource | null>(owner, "viewIndex.get", { id: listed.id }),
        readLocal<ViewLiveData | null>(owner, "viewIndex.data", { id: listed.id }),
        readLocal<ViewStorageState>(owner, "viewStorage.get", { viewId: listed.id }),
      ]);
      if (!view) return;
      const mark = `${view.version}:${live?.dataAt ?? 0}:${storage.seq}`;
      if (held?.mark === mark) return;
      if (!(await take(pass, item))) return;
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
      await settle(pass, item, mark);
    });
  }
};

/** Each Drive file the account doesn't have at that path, streamed from disk (a path the account already has keeps the account's file). */
const importDrive = async (pass: Pass): Promise<void> => {
  const { owner, cloud, subject } = pass;
  const files = await readLocal<DriveFile[]>(owner, "drive.files", { limit: LOCAL_DRIVE_LIMIT });
  const pending = files.filter((file) => {
    const held = pass.claims.get(driveItem(file.path));
    return !held || (held.subject === subject && held.mark !== String(file.updatedAt));
  });
  for (let start = 0; start < pending.length; start += DRIVE_VERSIONS_MAX_PATHS) {
    if (!pass.current()) return;
    const batch = pending.slice(start, start + DRIVE_VERSIONS_MAX_PATHS);
    const accountHas = await attempt(pass, "The account's Drive", () =>
      cloud.read("drive.versions", { paths: batch.map((file) => file.path) }, { timeoutMs: 20_000 }),
    );
    if (!accountHas) continue;
    for (const file of batch) {
      if (!pass.current()) return;
      const item = driveItem(file.path);
      await attempt(pass, `Drive file ${file.path}`, async () => {
        if (!(await take(pass, item))) return;
        if (accountHas[file.path] == null) {
          const body = await owner.driveBlob(file.path);
          if (!body) return; // Deleted since it was listed.
          const prepared = await cloud.call("drive.prepareUpload", { path: file.path, sizeBytes: body.size, contentType: file.contentType });
          const put = await putSignedUpload({ url: prepared.uploadUrl, body, contentType: prepared.contentType });
          if (!put.ok) throw new Error(`${file.path} couldn't be uploaded (${put.status}).`);
          await cloud.call("drive.finalizeUpload", { path: prepared.path, uploadId: prepared.uploadId, contentType: prepared.contentType, source: file.source });
        }
        await settle(pass, item, String(file.updatedAt));
      });
    }
  }
};

export type LocalOwnerImportOptions = {
  /** This computer's own store, once the host has attached it. */
  owner: () => LocalOwnerHost | null;
  /** The account's backend, for this account only: its calls fail once another is signed in. */
  client: () => BackendClient;
  subject: string;
  /** Whether `subject` is still the one signed in. */
  current: () => boolean;
};

/**
 * Brings what this computer kept while no one was signed in into `subject`'s account, on every
 * signed-in start: each view and Drive file on its own (one that fails doesn't hold up the rest),
 * again later with backoff while any failed, until everything this account took is there. Returns
 * the stop (sign-out or another account).
 */
export const startLocalOwnerImport = (options: LocalOwnerImportOptions): (() => void) => {
  let stopped = false;
  let wake: (() => void) | null = null;
  const live = () => !stopped && options.current();
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = null;
        resolve();
      };
    });
  void (async () => {
    let owner = options.owner();
    for (let tries = 0; !owner && tries < HOST_WAIT_TRIES && live(); tries += 1) {
      await sleep(HOST_WAIT_MS);
      owner = options.owner();
    }
    let delay = RETRY_FIRST_MS;
    while (owner && live()) {
      const cloud = options.client();
      let next: number | null = null;
      try {
        const claims = await readClaims(owner);
        await adoptLegacyMarks(owner, claims);
        const pass: Pass = { owner, cloud, subject: options.subject, claims, current: live, retry: false };
        await importViews(pass);
        await importDrive(pass);
        if (pass.retry) next = delay;
      } catch (error) {
        if (error instanceof SlowDown) next = Math.max(error.afterMs, 1_000);
        else if (live()) {
          console.warn("[local-owner] What this computer kept while signed out didn't reach the account yet", error);
          next = delay;
        }
      } finally {
        cloud.dispose();
      }
      if (next === null || !live()) return;
      await sleep(next);
      delay = Math.min(RETRY_MAX_MS, delay * 2);
    }
  })();
  return () => {
    stopped = true;
    wake?.();
  };
};
