import { useCallback } from "react";
import { cloudDriveEntry, type ConversationFileEntry } from "@/features/workspace-display/derive-conversation-files";
import { driveFolderExists } from "@/features/cloud/drive-folder";
import { openDisplayPayloadTab } from "@/features/workspace-display/open-payload";
import { showToast } from "@/ui/toast";

export type ConversationFileOpenKind =
  | "local"
  | "cloud-signed-url"
  | "cloud-not-stored";

export const conversationFileOpenKind = (
  entry: ConversationFileEntry,
): ConversationFileOpenKind => {
  if (!entry.cloudDriveFile) return "local";
  return entry.cloudDriveFile.stored === false
    ? "cloud-not-stored"
    : "cloud-signed-url";
};

/**
 * A linked Drive path (`kind: "link"`) opens as what the Drive says it is: a folder when something is
 * stored under it, else a file, whatever its name suggests (`reports/README`, `proof/v1.2`).
 */
const resolveLinkedDrivePath = async (entry: ConversationFileEntry): Promise<ConversationFileEntry> => {
  const file = entry.cloudDriveFile;
  if (file?.kind !== "link") return entry;
  const owner = entry.payload.cloudDriveOwner ?? null;
  const folder = await driveFolderExists(file.path, owner);
  if (folder === null) return entry;
  const { kind: _link, ...rest } = file;
  const resolved = cloudDriveEntry(folder ? { ...rest, kind: "folder" } : rest, entry.timestamp, owner);
  return { ...resolved, ...(entry.set ? { set: entry.set } : {}) };
};

export const openConversationFile = async (
  linked: ConversationFileEntry,
  onOpened?: () => void,
): Promise<boolean> => {
  const entry = await resolveLinkedDrivePath(linked);
  const kind = conversationFileOpenKind(entry);
  if (kind === "local") {
    openDisplayPayloadTab(entry.payload);
    onOpened?.();
    return true;
  }
  if (kind === "cloud-not-stored") {
    showToast({
      title: "File isn’t stored in Drive",
      description:
        "This output stayed in the task’s workspace and has no reusable cloud file to open.",
      variant: "error",
    });
    return false;
  }
  try {
    openDisplayPayloadTab({ ...entry.payload, cloudDrivePath: entry.cloudDriveFile!.path });
    onOpened?.();
    return true;
  } catch (error) {
    showToast({
      title: "Couldn’t open this Drive file",
      description:
        error instanceof Error && error.message.trim()
          ? error.message
          : "Try again in a moment.",
      variant: "error",
    });
    return false;
  }
};

export const useOpenConversationFile = (
  onOpened?: () => void,
): ((entry: ConversationFileEntry) => Promise<boolean>) =>
  useCallback(
    (entry: ConversationFileEntry) => openConversationFile(entry, onOpened),
    [onOpened],
  );
