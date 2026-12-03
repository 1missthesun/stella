import { driveFileLink } from "@/features/cloud/CloudFileSource";
import { setPhoneFileSaver, type PhoneSaveResult, type PhoneSaveTarget } from "../../../desktop-rune/ui/shell/phone";
import { fileTypeOf } from "@stella/views/picked-files";
import { handFileToSystem, savedFileName, savedFolder } from "../native/save-file";

// The file viewer's Save (desktop-rune PhoneFullscreenViewer, the file name's menu): the file shown,
// wherever it lives, handed to the system's save or share screen (../native/save-file.ts). A Drive
// file (this account's, or a paired computer's read over the link) downloads first, a piece at a
// time straight to disk, so a long video is never whole in memory.

const COPY_CHUNK = 4 * 1024 * 1024;

const removeFolder = (path: string) => {
  __native.removeFile(path);
  __native.removeFile(path.slice(0, path.lastIndexOf("/")));
};

/** A file on the phone copied to `to` a piece at a time. */
const copyFile = (from: string, to: string): boolean => {
  const size = __native.fileSize(from);
  if (size < 0) return false;
  if (size === 0) return __native.writeFile(to, new Uint8Array());
  for (let at = 0; at < size; at += COPY_CHUNK) {
    const bytes = __native.readFileRange(from, at, Math.min(COPY_CHUNK, size - at));
    if (!bytes || !__native.appendFile(to, bytes)) return false;
  }
  return true;
};

/** A link's bytes written to `to` as they arrive. */
const downloadTo = async (url: string, to: string): Promise<void> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(response.status === 404 ? "This file is no longer in the Drive." : `The download failed (${response.status}).`);
  if (!__native.writeFile(to, new Uint8Array())) throw new Error("Couldn't make room for it on this phone.");
  const reader = response.body?.getReader();
  if (!reader) {
    if (!__native.writeFile(to, new Uint8Array(await response.arrayBuffer()))) throw new Error("Couldn't save it on this phone.");
    return;
  }
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer);
    if (bytes.byteLength > 0 && !__native.appendFile(to, bytes)) throw new Error("Couldn't save it on this phone.");
  }
};

async function saveShownFile(target: PhoneSaveTarget): Promise<PhoneSaveResult> {
  const name = savedFileName(target.name);
  const type = fileTypeOf(name) || "application/octet-stream";
  const android = __native.env.platform === "android";
  if ("path" in target) {
    if (__native.fileSize(target.path) < 0) throw new Error("This file isn't on this phone.");
    // Android's save screen takes the name it is given; the share sheet names a file by its own
    // name, so on iOS it goes under the name shown (a computer's file is kept here under another).
    if (android) return (await handFileToSystem(target.path, name, type, false)) ? "saved" : "canceled";
    const copy = `${savedFolder()}/${name}`;
    if (!copyFile(target.path, copy)) {
      removeFolder(copy);
      throw new Error("Couldn't save it on this phone.");
    }
    await handFileToSystem(copy, name, type, true);
    return "handed";
  }
  const copy = `${savedFolder()}/${name}`;
  try {
    await downloadTo((await driveFileLink(target.drivePath, target.owner)).url, copy);
  } catch (error) {
    removeFolder(copy);
    throw error;
  }
  const saved = await handFileToSystem(copy, name, type, true);
  return android ? (saved ? "saved" : "canceled") : "handed";
}

setPhoneFileSaver(saveShownFile);
