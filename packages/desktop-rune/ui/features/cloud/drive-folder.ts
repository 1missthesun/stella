import { useEffect, useMemo, useState } from "react";
import type { DisplayFolderListing } from "@stella/contracts/desktop/desktop-types";
import { remoteConversations } from "@stella/contracts/remote-conversations";
import { backendClient } from "@/platform/backend/backend-client";

/** What a Drive path names: a stored file, a folder (files under it), or nothing. */
export type DrivePathKind = "file" | "folder" | "missing";

type DriveCaller = Pick<typeof backendClient, "call">;

/** The Drive a path is in: the signed-in account's, or a paired computer's chat's (`owner`) own. */
export const driveFor = (owner: string | null | undefined): DriveCaller | null =>
  owner ? (remoteConversations()?.drive?.(owner) ?? null) : backendClient;

const known = new Map<string, Promise<DrivePathKind>>();

/**
 * Looks a Drive path up: a file stored at exactly that path (it sorts first under itself as a prefix),
 * else a folder when any file is under `path/`. A failed lookup is not kept, so a later one retries.
 */
export const resolveDrivePathKind = (path: string, owner?: string | null): Promise<DrivePathKind> => {
  const key = `${owner ?? ""}\0${path}`;
  const cached = known.get(key);
  if (cached) return cached;
  const drive = driveFor(owner);
  if (!drive) return Promise.reject(new Error("That computer isn't connected right now."));
  const lookup = Promise.all([
    drive.call("drive.list", { prefix: path, limit: 1 }),
    drive.call("drive.list", { prefix: `${path}/`, limit: 1 }),
  ]).then(([exact, under]): DrivePathKind =>
    exact.files[0]?.path === path ? "file" : under.files.length > 0 ? "folder" : "missing",
  );
  known.set(key, lookup);
  lookup.catch(() => known.delete(key));
  return lookup;
};

/** The looked-up kinds of `paths` (each once), filled in as they answer. */
export const useDrivePathKinds = (paths: readonly string[], owner: string | null): ReadonlyMap<string, DrivePathKind> => {
  const joined = paths.join("\n");
  const [kinds, setKinds] = useState<ReadonlyMap<string, DrivePathKind>>(() => new Map());
  useEffect(() => {
    if (!joined) return;
    let live = true;
    for (const path of joined.split("\n")) {
      resolveDrivePathKind(path, owner).then(
        (kind) => {
          if (!live) return;
          setKinds((current) => (current.get(path) === kind ? current : new Map(current).set(path, kind)));
        },
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [joined, owner]);
  return useMemo(() => kinds, [kinds]);
};

/** The most rows one `drive.list` page answers (workers/cloud-builder drive.ts `MAX_LIST_LIMIT`). */
export const DRIVE_LIST_MAX = 500;
/** How many pages one folder listing reads before it says it shows only part of the folder. */
const DRIVE_MAX_PAGES = 40;
/** Sorts after every path under a subfolder: `after` it skips the rest of that subfolder's files. */
const PAST_SUBFOLDER = "\u{10FFFF}";

/**
 * A Drive folder's listing: its own files, and a folder for each first part of a deeper path. It
 * reads page after page in path order, jumping past each subfolder's files once it is seen, so a
 * folder holding many files deep in one subfolder still lists all its other entries. A paired
 * computer's chat (`owner`) reads that computer's own Drive.
 */
export const listDriveFolder = async (folder: string, owner: string | null): Promise<DisplayFolderListing> => {
  const drive = driveFor(owner);
  if (!drive) throw new Error("That computer isn't connected right now.");
  const prefix = `${folder}/`;
  const folders = new Map<string, number>();
  const files = new Map<string, DisplayFolderListing["entries"][number]>();
  const readPage = (after: string | undefined) => drive.call("drive.list", { prefix, limit: DRIVE_LIST_MAX, ...(after ? { after } : {}) });
  let after: string | undefined;
  let complete = false;
  for (let page = 0; page < DRIVE_MAX_PAGES && !complete; page += 1) {
    let read: Awaited<ReturnType<typeof readPage>>;
    try {
      read = await readPage(after);
    } catch (error) {
      // A backend from before `after` refuses a next page: what was read shows, said to be partial.
      if (after) break;
      throw error;
    }
    for (const file of read.files) {
      if (!file.path.startsWith(prefix)) continue;
      const rest = file.path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash < 0) {
        files.set(file.path, { name: file.name || rest, path: file.path, kind: "file", sizeBytes: file.sizeBytes, modifiedAt: file.updatedAt });
        continue;
      }
      const name = rest.slice(0, slash);
      folders.set(name, Math.max(folders.get(name) ?? 0, file.updatedAt));
    }
    const last = read.files[read.files.length - 1]?.path;
    complete = read.more === false || (read.more === undefined && read.files.length < DRIVE_LIST_MAX) || !last;
    if (complete || !last) break;
    const rest = last.startsWith(prefix) ? last.slice(prefix.length) : "";
    const slash = rest.indexOf("/");
    after = slash < 0 ? last : `${prefix}${rest.slice(0, slash)}/${PAST_SUBFOLDER}`;
  }
  const directories = [...folders].map(([name, modifiedAt]) => ({ name, path: `${prefix}${name}`, kind: "directory" as const, sizeBytes: 0, modifiedAt }));
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return { path: folder, entries: [...directories.sort(byName), ...[...files.values()].sort(byName)], truncated: !complete };
};
