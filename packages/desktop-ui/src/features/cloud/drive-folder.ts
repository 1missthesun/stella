import type { DisplayFolderListing } from "@stella/contracts/desktop/ipc-contract";
import { remoteConversations } from "@stella/contracts/remote-conversations";
import { backendClient } from "@/platform/backend/backend-client";

/**
 * The most rows one `drive.list` answers (workers/cloud-builder drive.ts `MAX_LIST_LIMIT`). It has no
 * cursor and orders a folder's whole subtree by path, so a full answer may leave out what sorts after
 * a large subfolder: the listing says it was cut short.
 */
export const DRIVE_LIST_MAX = 500;

/** A paired computer's chat (`owner`) reads that computer's own Drive. */
const driveFor = (owner: string | null) => {
  const drive = owner ? (remoteConversations()?.drive?.(owner) ?? null) : backendClient;
  if (!drive) throw new Error("That computer isn't connected right now.");
  return drive;
};

/** A Drive folder's listing: its own files, and a folder for each first part of a deeper path. */
export const listDriveFolder = async (folder: string, owner: string | null): Promise<DisplayFolderListing> => {
  const prefix = `${folder}/`;
  const { files } = await driveFor(owner).call("drive.list", { prefix, limit: DRIVE_LIST_MAX });
  const folders = new Map<string, number>();
  const entries: DisplayFolderListing["entries"] = [];
  for (const file of files) {
    if (!file.path.startsWith(prefix)) continue;
    const rest = file.path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) {
      entries.push({ name: file.name || rest, path: file.path, kind: "file", sizeBytes: file.sizeBytes, modifiedAt: file.updatedAt });
      continue;
    }
    const name = rest.slice(0, slash);
    folders.set(name, Math.max(folders.get(name) ?? 0, file.updatedAt));
  }
  const directories = [...folders].map(([name, modifiedAt]) => ({ name, path: `${prefix}${name}`, kind: "directory" as const, sizeBytes: 0, modifiedAt }));
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return { path: folder, entries: [...directories.sort(byName), ...entries.sort(byName)], truncated: files.length >= DRIVE_LIST_MAX };
};

/**
 * Whether a Drive path is a folder, from the Drive itself: something is stored under it. Null when the
 * Drive can't be asked (offline, the computer gone), for the caller's own guess.
 */
export const driveFolderExists = async (path: string, owner: string | null): Promise<boolean | null> => {
  try {
    const prefix = `${path}/`;
    const { files } = await driveFor(owner).call("drive.list", { prefix, limit: 1 });
    return files.some((file) => file.path.startsWith(prefix));
  } catch {
    return null;
  }
};
