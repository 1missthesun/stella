// Files and sounds for Stella Views on the Rune desktop: `stella.pickFile` / `pickFiles` (the
// system dialog, previews for images off the host thread), `file.read`, `saveFile` of text, bytes
// or a picked file, `keepFile` / `removeFile` in the user's Drive, and `stella.sound` played from
// a small WAV through the host's audio player (silent in muted test copies).
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { ViewCapabilities } from "@stella/views/session";
import {
  HeldFiles,
  VIEW_FILE_LIMITS,
  acceptExtensions,
  base64Size,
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
import { soundGate, soundKey, soundLength, soundSamples, soundVoices, soundWav } from "@stella/views/sound";
import { playAudioFile } from "../platform/audio-player";
import type { engine as BridgeEngine } from "../bridge";
import type { ImageJob, ImageResult } from "./view-image-worker";

type Engine = typeof BridgeEngine;
type Held = { path: string; name: string; type: string; size: number };

const string = (v: unknown) => (typeof v === "string" ? v : String(v ?? ""));

let worker: Worker | null = null;
let workerIdle: ReturnType<typeof setTimeout> | null = null;
let jobSeq = 0;
const jobs = new Map<number, (result: ImageResult) => void>();

/** Shrinks an image in the worker (view-image-worker.ts); null when it can't be decoded. */
export function shrinkImage(job: Omit<ImageJob, "id">): Promise<Extract<ImageResult, { ok: true }> | null> {
  if (!worker) {
    const w = new Worker(join(import.meta.dir, "view-image-worker.ts"));
    w.onmessage = (e: MessageEvent<ImageResult>) => {
      const settle = jobs.get(e.data.id);
      jobs.delete(e.data.id);
      settle?.(e.data);
      if (jobs.size) return;
      // An idle worker goes after a while (photon holds tens of MB).
      workerIdle = setTimeout(() => {
        if (jobs.size || worker !== w) return;
        w.terminate();
        worker = null;
      }, 30_000);
      workerIdle.unref?.();
    };
    w.onerror = () => {
      for (const settle of jobs.values()) settle({ id: -1, ok: false, error: "The image worker stopped" });
      jobs.clear();
      w.terminate();
      if (worker === w) worker = null;
    };
    worker = w;
  }
  if (workerIdle) clearTimeout(workerIdle);
  const id = ++jobSeq;
  return new Promise((resolve) => {
    jobs.set(id, (result) => resolve(result.ok ? result : null));
    worker!.postMessage({ ...job, id } satisfies ImageJob);
  });
}

/** A file name with the extension its (possibly re-encoded) type has. */
const withExtension = (name: string, type: string): string => {
  const ext = extensionForType(type);
  if (!ext) return name;
  const dot = name.lastIndexOf(".");
  const current = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (current === ext || (ext === "jpg" && current === "jpeg")) return name;
  return `${dot > 0 ? name.slice(0, dot) : name}.${ext}`;
};

export function viewFileCapabilities(engine: Engine, drive: () => ViewDriveClient | null): ViewCapabilities {
  const held = new HeldFiles<Held>();
  const describe = async (path: string, viewId: string, imageSize: number): Promise<PickedFileReply> => {
    const name = basename(path);
    const size = statSync(path).size;
    const type = fileTypeOf(name);
    const reply: PickedFileReply = { id: held.hold(viewId, { path, name, type, size }), name, type, size, path, lastModified: Math.round(statSync(path).mtimeMs) };
    if (isTextType(type) || (!type && size <= 1024 * 1024)) {
      const text = readFileSync(path).subarray(0, VIEW_FILE_LIMITS.textBytes).toString("utf8");
      // An unknown type reads as text only when it looks like text.
      if (type || !text.includes("\u0000")) reply.text = text;
    }
    if (isImageType(type)) {
      const preview = await shrinkImage({ path, longEdge: imageSize, quality: VIEW_FILE_LIMITS.imageQuality, type });
      if (preview) {
        reply.width = preview.fullWidth;
        reply.height = preview.fullHeight;
        reply.dataUrl = `data:${preview.type};base64,${preview.base64}`;
      }
    }
    return reply;
  };

  /** What `saveFile` / `keepFile` were given, as bytes and a type. */
  const bytesOf = (raw: unknown, name: string, typeHint: unknown, viewId: string): { body: Uint8Array; type: string; path?: string; name?: string } => {
    const content = fileContentOf(raw, name, typeHint);
    if (content.kind === "text") return { body: new TextEncoder().encode(content.text), type: content.type };
    if (content.kind === "bytes") {
      if (base64Size(content.base64) > VIEW_FILE_LIMITS.readBytes) throw new Error(`Files from a view can be up to ${VIEW_FILE_LIMITS.readBytes / 1024 / 1024} MB`);
      return { body: new Uint8Array(Buffer.from(content.base64, "base64")), type: content.type };
    }
    const file = held.get(viewId, content.id);
    return { body: new Uint8Array(0), type: content.type ?? file.type, path: file.path, name: file.name };
  };

  return {
    pickFile: async ([options, many], context) => {
      const pick = pickOptionsOf(options, many === true);
      const extensions = acceptExtensions(pick.accept);
      const paths = await engine.dialog.openFile({
        multi: pick.multiple,
        ...(extensions ? { filters: [{ name: pick.accept.imagesOnly ? "Images" : "Files", extensions }] } : {}),
      });
      if (!paths?.length) return pick.multiple ? [] : null;
      const files = await Promise.all(paths.slice(0, pick.multiple ? pick.max : 1).map((p) => describe(p, context.viewId, pick.imageSize)));
      return pick.multiple ? files : files[0]!;
    },
    "file.read": async ([id], context) => {
      const file = held.get(context.viewId, id);
      const size = statSync(file.path).size;
      if (size > VIEW_FILE_LIMITS.readBytes) throw new Error(`${file.name} is bigger than ${VIEW_FILE_LIMITS.readBytes / 1024 / 1024} MB, too big to read in a view`);
      return readFileSync(file.path).toString("base64");
    },
    saveFile: async ([name, content, options], context) => {
      const fileName = basename(string(name)) || "file.txt";
      const given = bytesOf(content, fileName, (options as { type?: unknown } | undefined)?.type, context.viewId);
      const path = await engine.dialog.saveFile({ defaultPath: fileName });
      if (!path) return null;
      if (given.path) copyFileSync(given.path, path);
      else writeFileSync(path, given.body);
      return path;
    },
    keepFile: async ([content, options], context) => {
      const o = (options ?? {}) as { name?: unknown; imageSize?: unknown; type?: unknown };
      const asked = string(o.name).trim();
      const given = bytesOf(content, asked || "file", o.type, context.viewId);
      let name = asked || given.name || `file.${extensionForType(given.type) || "bin"}`;
      let type = given.type || fileTypeOf(name);
      let body = given.path ? new Uint8Array(readFileSync(given.path)) : given.body;
      let width: number | undefined;
      let height: number | undefined;
      const size = Number(o.imageSize);
      if (isImageType(type) && Number.isFinite(size) && size > 0) {
        const shrunk = await shrinkImage({
          ...(given.path ? { path: given.path } : { base64: Buffer.from(body).toString("base64") }),
          longEdge: Math.round(Math.min(VIEW_FILE_LIMITS.maxImageSize * 2, Math.max(VIEW_FILE_LIMITS.minImageSize, size))),
          quality: 0.86,
          type,
        });
        if (shrunk) {
          body = new Uint8Array(Buffer.from(shrunk.base64, "base64"));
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
    "sound.play": viewSound(),
  };
}

/** `stella.sound.play`: renders the sound to a WAV once (cached by what it is) and plays it. */
function viewSound(): NonNullable<ViewCapabilities["sound.play"]> {
  const gate = soundGate();
  const dir = join(tmpdir(), `stella-view-sounds-${process.pid}`);
  /** Rendered files, oldest first; a few dozen at most. */
  const files: string[] = [];
  return async ([sound, options], context) => {
    try {
      const { voices, volume } = soundVoices(sound, options);
      if (!voices.length) return;
      if (!gate.take(context.viewId, soundLength(voices))) return;
      const file = join(dir, `${soundKey(voices, volume)}.wav`);
      if (!existsSync(file)) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, soundWav(soundSamples(voices, volume)));
        files.push(file);
        while (files.length > 48) rmSync(files.shift()!, { force: true });
      }
      const playback = playAudioFile(file, { volume: 1, deviceId: null });
      void playback?.finished.catch(() => undefined);
    } catch {
      // No sound is never an error for the view.
    }
  };
}
