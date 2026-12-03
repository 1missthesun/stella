import type { EventRecord } from "@/features/chat/lib/event-transforms";
import { extractFileLinkTargets } from "@stella/contracts/local-file-links";
import {
  cloudWorldDriveName,
  driveLinkNamesFolder,
  driveLinkPath,
  driveNameHasExtension,
  isCloudWorldAppPath,
} from "@stella/contracts/cloud-world-paths";
import {
  isDisplayTabPayload,
  type DisplayTabPayload,
} from "@stella/contracts/desktop/display-payload";
import { buildPayloadFromBarePath } from "@/features/chat/lib/derive-turn-resource";
import { displayPayloadForStellaFile } from "@/features/chat/lib/stella-file-links";

export type ConversationFileEntry = {
  path: string;
  timestamp: number;
  payload: DisplayTabPayload;
  cloudDriveFile?: CloudDriveConversationFile;
  set?: ConversationFileSet;
};

export type ConversationFileSet = {
  key: string;
  from: "stella" | "user";
  order: number;
};

export type CloudDriveConversationFile = {
  path: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  stored?: boolean;
  /**
   * A Drive object is a file unless it says otherwise: a reply's saved files, a folder listing's rows
   * and Work Files are records of stored files. `folder`: known to be one (a link written with a
   * trailing slash, or the Drive said so). `link`: a path a message linked to, which may name either;
   * it reads as its name suggests (no extension, a folder) until the Drive says which
   * (`resolveDrivePathKind`, on open and for its pill).
   */
  kind?: "folder" | "link";
};

const cloudDriveFilesFrom = (value: unknown): CloudDriveConversationFile[] => {
  if (!Array.isArray(value)) return [];
  const files: CloudDriveConversationFile[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const file = entry as {
      path?: unknown;
      name?: unknown;
      sizeBytes?: unknown;
      contentType?: unknown;
      stored?: unknown;
    };
    if (typeof file.path !== "string" || !file.path) continue;
    files.push({
      path: file.path,
      name:
        typeof file.name === "string" && file.name
          ? file.name
          : (file.path.split("/").pop() ?? file.path),
      sizeBytes:
        typeof file.sizeBytes === "number" && Number.isFinite(file.sizeBytes)
          ? file.sizeBytes
          : 0,
      contentType:
        typeof file.contentType === "string" && file.contentType
          ? file.contentType
          : "application/octet-stream",
      ...(file.stored === false ? { stored: false } : {}),
    });
  }
  return files;
};

export const responseTextForFileLinks = (event: EventRecord): string => {
  if (!event.payload || typeof event.payload !== "object") return "";
  if (event.type === "assistant_message") {
    return typeof event.payload.text === "string" ? event.payload.text : "";
  }
  if (event.type === "agent-completed") {
    return typeof event.payload.result === "string" ? event.payload.result : "";
  }
  return "";
};

/** `owner`: the paired computer's chat a file of that computer's own Drive came from. */
export const cloudDriveEntry = (
  file: CloudDriveConversationFile,
  timestamp: number,
  owner?: string | null,
): ConversationFileEntry => {
  const iconPath = file.path.startsWith("/") ? file.path : `/${file.path}`;
  const folder = file.kind === "folder" || (file.kind === "link" && !driveNameHasExtension(file.path));
  const typed = folder
    ? ({ kind: "folder", filePath: iconPath, title: file.name, createdAt: timestamp } as const)
    : displayPayloadForStellaFile(iconPath, timestamp);
  const payload: DisplayTabPayload =
    typed && isDisplayTabPayload(typed) && typed.kind !== "source-diff"
      ? typed
      : {
          kind: "media",
          asset: { kind: "download", filePath: iconPath, label: file.name },
          createdAt: timestamp,
        };
  return {
    path: file.path,
    timestamp,
    payload: owner ? { ...payload, cloudDriveOwner: owner } : payload,
    cloudDriveFile: file,
  };
};

/** A `stella://drive/…` link's entry: a folder when written with a trailing slash, else a `link`. */
export const driveLinkEntry = (
  target: string,
  timestamp: number,
  owner?: string | null,
): ConversationFileEntry | null => {
  const drivePath = driveLinkPath(target);
  if (!drivePath) return null;
  return cloudDriveEntry(
    {
      path: drivePath,
      name: cloudWorldDriveName(drivePath),
      sizeBytes: 0,
      contentType: "application/octet-stream",
      kind: driveLinkNamesFolder(target) ? "folder" : "link",
    },
    timestamp,
    owner,
  );
};

/** A linked path's entry once the Drive said what it is (one it has nothing at stays as it was). */
export const confirmedDriveEntry = (
  entry: ConversationFileEntry,
  kind: "file" | "folder" | "missing",
): ConversationFileEntry => {
  const file = entry.cloudDriveFile;
  if (file?.kind !== "link" || kind === "missing") return entry;
  const { kind: _link, ...rest } = file;
  return {
    ...cloudDriveEntry(kind === "folder" ? { ...rest, kind } : rest, entry.timestamp, entry.payload.cloudDriveOwner),
    ...(entry.set ? { set: entry.set } : {}),
  };
};

/** A paired computer's chat (`owner`) links to that computer's own Drive: its Drive files open from there. */
export const withDriveOwner = (entries: readonly ConversationFileEntry[], owner: string | null | undefined): readonly ConversationFileEntry[] =>
  owner
    ? entries.map((entry) => (entry.cloudDriveFile ? { ...entry, payload: { ...entry.payload, cloudDriveOwner: owner } } : entry))
    : entries;

export function deriveConversationFiles(
  events: ReadonlyArray<EventRecord>,
  options?: { cap?: number },
): ConversationFileEntry[] {
  const seen = new Map<string, ConversationFileEntry>();

  for (const event of events) {
    const eventPayload = event.payload as
      | { cloudDriveFiles?: unknown }
      | undefined;
    let order = 0;
    const from = event.type === "user_message" ? "user" : "stella";
    const nextSet = (): ConversationFileSet => ({
      key: event._id,
      from,
      order: order++,
    });
    for (const file of cloudDriveFilesFrom(eventPayload?.cloudDriveFiles)) {
      seen.set(`cloud:${file.path}`, {
        ...cloudDriveEntry(file, event.timestamp),
        set: nextSet(),
      });
    }

    for (const filePath of extractFileLinkTargets(
      responseTextForFileLinks(event),
    )) {
      if (isCloudWorldAppPath(filePath)) continue;
      const linked = driveLinkEntry(filePath, event.timestamp);
      if (linked) {
        const key = `cloud:${linked.path}`;
        const earlier = seen.get(key);
        // The same path linked with and without its slash: the slash says folder.
        if (!earlier || (earlier.cloudDriveFile?.kind === "link" && linked.cloudDriveFile?.kind === "folder")) {
          seen.set(key, { ...linked, set: earlier?.set ?? nextSet() });
        }
        continue;
      }
      const payload = buildPayloadFromBarePath(filePath, event.timestamp, {
        developerResourcesEnabled: true,
      });
      if (!payload || !isDisplayTabPayload(payload)) continue;
      seen.set(filePath, {
        path: filePath,
        timestamp: event.timestamp,
        payload,
        set: nextSet(),
      });
    }
  }

  const all = Array.from(seen.values()).sort(
    (a, b) => b.timestamp - a.timestamp,
  );
  return options?.cap === undefined ? all : all.slice(0, options.cap);
}
