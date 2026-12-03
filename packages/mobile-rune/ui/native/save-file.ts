import { command } from "../../../desktop-rune/host/bridge";
import { phoneRequest } from "./app";

// How the phone puts a file somewhere the person chooses: iOS's share sheet (Save to Files, Save
// Image, AirDrop, a message), Android's Create Document screen (Pickers.kt `file.saveAs`), which
// writes it where they picked. A view's `saveFile` and the file viewer's Save both come here.

/** The phone's own name for a file: its last path part, with no control characters. */
export const savedFileName = (name: string): string =>
  Array.from(name.split(/[\\/]/u).pop() ?? "", (char) => (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f ? "-" : char)).join("") || "file";

/**
 * A folder of its own under the app's temporary files, away from its kept files (Documents holds
 * its logs and state), for one file to be handed over under its own name. App.swift removes it once
 * the share sheet is done with it.
 */
export const savedFolder = (): string => {
  const folder = Array.from(__native.random(8), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${__native.env.tmp.replace(/\/$/u, "")}/saved/${folder}`;
};

/**
 * Hands `path` to the system. On Android the person picks where it goes (Files, Drive, Downloads)
 * and it is there, written and closed, before this returns its name; null when they cancel. On iOS
 * the share sheet takes it and this returns its name at once. `temporary`: the file was made in a
 * `savedFolder()` only to be handed over, and goes with its folder afterwards.
 */
export async function handFileToSystem(path: string, name: string, type: string, temporary: boolean): Promise<string | null> {
  if (__native.env.platform === "android") {
    try {
      const saved = await phoneRequest<{ name: string; uri: string } | null>("file.saveAs", { path, name, type: type || "application/octet-stream" });
      return saved ? saved.name : null;
    } finally {
      if (temporary) {
        __native.removeFile(path);
        __native.removeFile(path.slice(0, path.lastIndexOf("/")));
      }
    }
  }
  command({ cmd: "share", path, ...(temporary ? { removeAfter: true } : {}) });
  return name;
}
