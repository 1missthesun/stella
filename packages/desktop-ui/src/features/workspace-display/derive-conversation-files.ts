import type { EventRecord } from "@/features/chat/lib/event-transforms";
import { extractFileLinkTargets } from "@stella/contracts/local-file-links";
import {
  cloudWorldDriveName,
  driveLinkPath,
  isCloudWorldAppPath,
  isDriveFolderPath,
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
   * A Drive object is a file unless it says otherwise. `folder`: known to be one. `link`: a path a
   * message linked to, which may name either; it reads as the path suggests (no extension, a
   * folder) until opened, when the Drive itself says which (`openConversationFile`).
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
  // A folder opens as one, listing what is in it (FolderTabContent's Drive listing).
  const folder = file.kind === "folder" || (file.kind === "link" && isDriveFolderPath(file.path));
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
      const drivePath = driveLinkPath(filePath);
      if (drivePath) {
        const key = `cloud:${drivePath}`;
        if (!seen.has(key)) {
          seen.set(key, {
            ...cloudDriveEntry(
              {
                path: drivePath,
                name: cloudWorldDriveName(drivePath),
                sizeBytes: 0,
                contentType: "application/octet-stream",
                kind: "link",
              },
              event.timestamp,
            ),
            set: nextSet(),
          });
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
