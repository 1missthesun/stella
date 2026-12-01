import { provideAttachmentFileSource } from "@/features/cloud/browser-chat-attachments";
import { fileFromPath } from "../../../desktop-rune/ui/chat/attach-paths";

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

/** The pickers stage each item in a folder of its own under one of these (Pickers.swift, Pickers.kt). */
const isStagedPick = (path: string) => /\/(Picked|picked)\/[0-9A-Fa-f-]{36}\/[^/]+$/.test(path);

provideAttachmentFileSource({
  open(localPath) {
    const size = __native.fileSize?.(localPath);
    if (size !== undefined && size <= 0) return null;
    return fileFromPath(localPath);
  },
  discard(localPath) {
    if (!isStagedPick(localPath)) return;
    __native.removeFile(localPath);
    __native.removeFile(parentOf(localPath));
  },
});
