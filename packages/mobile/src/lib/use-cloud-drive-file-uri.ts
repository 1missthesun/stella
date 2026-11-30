import { serverNow } from "@stella/contracts/server-clock";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { DriveFileUrl } from "@stella/contracts/backend/drive";
import { getBackendClient } from "./backend";
import { driveFileVersions, useDriveFileVersion } from "./drive-file-versions";
import { computerDrive, subscribeComputerDrive, type ComputerDrive } from "./computer-drive-scope";

const REFRESH_MARGIN_MS = 30_000;
/** How long a computer's Drive file is trusted before its version is asked for again. */
const COMPUTER_RECHECK_MS = 5 * 60_000;

const cache = new Map<string, DriveFileUrl>();
const inflight = new Map<string, Promise<DriveFileUrl>>();
let generation = 0;

/** Where a path's URL is kept: a computer's files apart from the account's. */
const slotOf = (path: string, drive: ComputerDrive | null): string =>
  drive ? `${drive.conversationId}\n${path}` : path;

const isCurrent = (path: string, entry: DriveFileUrl): boolean => {
  if (entry.url.startsWith("file:")) return true;
  const current = driveFileVersions.version(path);
  return current === undefined || current === entry.version;
};

const fresh = (
  path: string,
  entry: DriveFileUrl | undefined,
): entry is DriveFileUrl =>
  entry !== undefined &&
  entry.expiresAt > serverNow() + REFRESH_MARGIN_MS &&
  isCurrent(path, entry);

/** A Drive file's URL: from the open computer chat's Drive while one is open, else the account's. */
export const resolveCloudDriveFile = async (
  path: string,
): Promise<DriveFileUrl> => {
  const drive = computerDrive();
  const slot = slotOf(path, drive);
  const cached = cache.get(slot);
  if (fresh(path, cached)) return cached;
  const pending = inflight.get(slot);
  if (pending) {
    const settled = await pending;
    if (isCurrent(path, settled)) return settled;
  }
  const owner = generation;
  const request: Promise<DriveFileUrl> = (
    drive
      ? drive.resolve(path).then((entry) => ({ ...entry, expiresAt: serverNow() + COMPUTER_RECHECK_MS }))
      : getBackendClient().call("drive.fileUrl", { path })
  )
    .then((entry) => {
      if (owner === generation) {
        cache.set(slot, entry);
        if (!drive) driveFileVersions.track(path);
      }
      return entry;
    })
    .finally(() => {
      if (inflight.get(slot) === request) inflight.delete(slot);
    });
  inflight.set(slot, request);
  return await request;
};

export const resolveCloudDriveFileUri = async (
  path: string,
): Promise<string> => (await resolveCloudDriveFile(path)).url;

export const cloudDriveUrlExpiry = (url: string): number | null => {
  for (const entry of cache.values()) {
    if (entry.url === url) return entry.expiresAt - REFRESH_MARGIN_MS;
  }
  return null;
};

export const clearCloudDriveFileUris = (): void => {
  generation += 1;
  cache.clear();
  inflight.clear();
};

export const useCloudDriveFileUri = (
  path: string | null,
): { uri: string | null; failed: boolean } => {
  const version = useDriveFileVersion(path);
  const drive = useSyncExternalStore(subscribeComputerDrive, computerDrive);
  const slot = path ? slotOf(path, drive) : null;
  const [state, setState] = useState<{
    slot: string | null;
    uri: string | null;
    failed: boolean;
  }>(() => {
    const cached = slot ? cache.get(slot) : undefined;
    return { slot, uri: path && fresh(path, cached) ? cached.url : null, failed: false };
  });

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      void resolveCloudDriveFileUri(path)
        .then((uri) => {
          if (cancelled) return;
          setState({ slot: slotOf(path, drive), uri, failed: false });
          const expiresAt = cache.get(slotOf(path, drive))?.expiresAt ?? 0;
          const delay = Math.max(1_000, expiresAt - serverNow() - REFRESH_MARGIN_MS);
          timer = setTimeout(load, Math.min(delay, 2_147_483_647));
        })
        .catch(() => {
          if (!cancelled) setState({ slot: slotOf(path, drive), uri: null, failed: true });
        });
    };
    load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [path, version, drive]);

  if (state.slot !== slot) {
    const cached = slot ? cache.get(slot) : undefined;
    return { uri: path && fresh(path, cached) ? cached.url : null, failed: false };
  }
  return { uri: state.uri, failed: state.failed };
};
