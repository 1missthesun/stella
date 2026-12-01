// Files for Stella Views on the phone, in place of the browser's (web/views/view-files.ts): the
// phone's own picker for `stella.pickFile` / `pickFiles` (iOS: a sheet of the camera, the photo
// library and Files, ios/StellaRune/Pickers.swift, whose photos arrive already made small enough to
// send by PickedImages.swift; Android: the photo picker or the system file picker, Pickers.kt),
// image previews drawn natively (`media.imagePreview`), `file.read`, `saveFile` (iOS: the share
// sheet; Android: the system's Create Document screen, which writes the file where the person
// chose), and `keepFile` / `removeFile` in the user's Drive.
import type { ViewCapabilities } from "@stella/views/session";
import {
  HeldFiles,
  VIEW_FILE_LIMITS,
  acceptExtensions,
  base64Size,
  base64ToBytes,
  bytesToBase64,
  extensionForType,
  fileContentOf,
  fileTypeOf,
  isImageType,
  isTextType,
  keepInDrive,
  pickOptionsOf,
  removeKeptFile,
  type PickedFileReply,
  type ViewDriveClient,
} from "@stella/views/picked-files";
import { command, engine } from "../../../../../desktop-rune/host/bridge";
import { phoneRequest } from "../../../../ui/native/app";

type Held = { path: string; name: string; type: string; size: number };
type Preview = { base64: string; type: string; width: number; height: number; fullWidth: number; fullHeight: number };

const string = (v: unknown) => (typeof v === "string" ? v : String(v ?? ""));
const platform = () => __native.env.platform;
const nameOf = (path: string) => path.split("/").pop() || "file";

/** An image at most `longEdge` on its long side, upright, as the phone draws it; null when it can't be read. */
const preview = (path: string, longEdge: number, quality: number): Promise<Preview | null> =>
  phoneRequest<Preview>("media.imagePreview", { path, longEdge, quality }).catch(() => null);

const withExtension = (name: string, type: string): string => {
  const ext = extensionForType(type);
  if (!ext) return name;
  const dot = name.lastIndexOf(".");
  const current = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (current === ext || (ext === "jpg" && current === "jpeg")) return name;
  return `${dot > 0 ? name.slice(0, dot) : name}.${ext}`;
};

/** A scratch file for bytes the phone's native side reads by path (a kept image to shrink). */
function scratch(body: Uint8Array, name: string): string | null {
  const path = `${__native.env.tmp}/view-${Date.now().toString(36)}-${name.replace(/[^\w.-]+/gu, "_")}`;
  return __native.writeFile(path, body) ? path : null;
}

export function browserFileCapabilities(drive: () => ViewDriveClient | null): ViewCapabilities {
  const held = new HeldFiles<Held>();

  const describe = async (path: string, viewId: string, imageSize: number): Promise<PickedFileReply | null> => {
    // Its size from disk, and only as much of it as the view's text gets: a picked video is never read.
    const size = __native.fileSize(path);
    if (size < 0) return null;
    const name = nameOf(path);
    const type = fileTypeOf(name);
    const reply: PickedFileReply = { id: held.hold(viewId, { path, name, type, size }), name, type, size, lastModified: Date.now() };
    if (isTextType(type) || (!type && size <= 1024 * 1024)) {
      const text = new TextDecoder().decode(__native.readFileRange(path, 0, VIEW_FILE_LIMITS.textBytes) ?? new Uint8Array());
      // An unknown type reads as text only when it looks like text.
      if (type || !text.includes("\u0000")) reply.text = text;
    }
    if (isImageType(type)) {
      const shown = await preview(path, imageSize, VIEW_FILE_LIMITS.imageQuality);
      if (shown) {
        reply.width = shown.fullWidth;
        reply.height = shown.fullHeight;
        reply.dataUrl = `data:${shown.type};base64,${shown.base64}`;
      }
    }
    return reply;
  };

  /** What `saveFile` / `keepFile` were given, as bytes and a type (a picked file's by its path). */
  const bytesOf = (raw: unknown, name: string, typeHint: unknown, viewId: string): { body: Uint8Array; type: string; path?: string; name?: string } => {
    const content = fileContentOf(raw, name, typeHint);
    if (content.kind === "text") return { body: new TextEncoder().encode(content.text), type: content.type };
    if (content.kind === "bytes") {
      if (base64Size(content.base64) > VIEW_FILE_LIMITS.readBytes) throw new Error(`Files from a view can be up to ${VIEW_FILE_LIMITS.readBytes / 1024 / 1024} MB`);
      return { body: base64ToBytes(content.base64), type: content.type };
    }
    const file = held.get(viewId, content.id);
    const body = __native.readFile(file.path);
    if (!body) throw new Error(`${file.name} is no longer on this phone`);
    return { body, type: content.type ?? file.type, path: file.path, name: file.name };
  };

  return {
    pickFile: async ([options, many], context) => {
      const pick = pickOptionsOf(options, many === true);
      const extensions = acceptExtensions(pick.accept);
      // The phone offers the camera and the photo library only when `accept` lets pictures through.
      const paths = await engine.dialog.openFile({
        multi: pick.multiple,
        ...(extensions ? { filters: [{ name: pick.accept.imagesOnly ? "Images" : "Files", extensions }] } : {}),
      });
      if (!paths?.length) return pick.multiple ? [] : null;
      const files = (await Promise.all(paths.slice(0, pick.multiple ? pick.max : 1).map((p) => describe(p, context.viewId, pick.imageSize)))).filter(
        (f): f is PickedFileReply => f !== null,
      );
      return pick.multiple ? files : (files[0] ?? null);
    },
    "file.read": async ([id], context) => {
      const file = held.get(context.viewId, id);
      if (file.size > VIEW_FILE_LIMITS.readBytes) throw new Error(`${file.name} is bigger than ${VIEW_FILE_LIMITS.readBytes / 1024 / 1024} MB, too big to read in a view`);
      const bytes = __native.readFile(file.path);
      if (!bytes) throw new Error(`${file.name} is no longer on this phone`);
      return bytesToBase64(bytes);
    },
    saveFile: async ([name, content, options], context) => {
      const fileName = string(name).split(/[\\/]/u).pop() || "file.txt";
      const given = bytesOf(content, fileName, (options as { type?: unknown } | undefined)?.type, context.viewId);
      // Under its own name in a folder of its own, away from the app's files (Documents holds its
      // logs and state).
      const folder = Array.from(__native.random(8), (b) => b.toString(16).padStart(2, "0")).join("");
      const dir = `${__native.env.tmp.replace(/\/$/u, "")}/saved/${folder}`;
      const path = `${dir}/${fileName}`;
      if (!__native.writeFile(path, given.body)) throw new Error(`Couldn't save ${fileName}`);
      if (platform() === "android") {
        // The person picks where it goes (Files, Drive, Downloads); it is there, written and
        // closed, before the view hears its name. Cancelling is null, as a desktop dialog's.
        try {
          const saved = await phoneRequest<{ name: string; uri: string } | null>("file.saveAs", { path, name: fileName, type: given.type || fileTypeOf(fileName) || "application/octet-stream" });
          return saved ? saved.name : null;
        } finally {
          __native.removeFile(path);
          __native.removeFile(dir);
        }
      }
      // The share sheet is how an iPhone puts a file somewhere: Files, Drive, a message.
      command({ cmd: "share", path, removeAfter: true });
      return fileName;
    },
    keepFile: async ([content, options], context) => {
      const o = (options ?? {}) as { name?: unknown; imageSize?: unknown; type?: unknown };
      const asked = string(o.name).trim();
      const given = bytesOf(content, asked || "file", o.type, context.viewId);
      let name = asked || given.name || `file.${extensionForType(given.type) || "bin"}`;
      let type = given.type || fileTypeOf(name);
      let body = given.body;
      let width: number | undefined;
      let height: number | undefined;
      const size = Number(o.imageSize);
      if (isImageType(type) && Number.isFinite(size) && size > 0) {
        const path = given.path ?? scratch(body, name);
        const shrunk = path
          ? await preview(path, Math.round(Math.min(VIEW_FILE_LIMITS.maxImageSize * 2, Math.max(VIEW_FILE_LIMITS.minImageSize, size))), 0.86)
          : null;
        if (path && !given.path) __native.removeFile(path);
        if (shrunk) {
          body = base64ToBytes(shrunk.base64);
          type = shrunk.type;
          width = shrunk.width;
          height = shrunk.height;
          name = withExtension(name, type);
        }
      }
      return await keepInDrive(drive(), { viewTitle: context.title, name, type, body, ...(width ? { width } : {}), ...(height ? { height } : {}) });
    },
    removeFile: async ([src]) => {
      await removeKeptFile(drive(), src);
    },
  };
}
