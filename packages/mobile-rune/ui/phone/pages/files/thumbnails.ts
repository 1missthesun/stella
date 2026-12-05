import { useEffect, useRef, useSyncExternalStore } from "react";
import { backendClient } from "@/platform/backend/backend-client";
import { setPhoneDrivePictures, setPhoneDriveThumbnails } from "../../../../../desktop-rune/ui/shell/phone";
import { fileExtension, type ThumbnailKind } from "./model";
import { phoneRequest } from "../../../native/app";
import { diagnosticsOwner } from "../../../../js/diagnostics";

// packages/mobile's file-thumbnails in Rune: a Drive file's picture, a video's poster frame, a
// recording's waveform, a document's first page (Quick Look's, as RN renders PDFs and Office
// files), a page preview or opening text, fetched once per version into the app's caches and kept
// across launches. Pictures are files on
// disk so the engine decodes them at the size they are drawn (`<image src={path} w>`), never at
// full size on a tile.

/** `page`: a document's first page (its width over height), drawn across its sheet from the top. */
export type Thumbnail = { kind: "image"; path: string; page?: number } | { kind: "text"; text: string } | { kind: "audio"; peaks: number[] };
export type ThumbnailState = { status: "pending" } | { status: "ready"; thumbnail: Thumbnail } | { status: "none" };

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 12 * 1024 * 1024;
const PEAKS = 52;
/** The largest tile a thumbnail is drawn in (points); the native side scales by the screen. */
const TILE = { width: 220, height: 220 } as const;
const TEXT_BYTES = 8 * 1024;
const TEXT_CHARS = 1_600;
const CONCURRENCY = 3;
const RETRY_AFTER_MS = 60_000;
const MAX_KEPT = 600;
const SAVE_AFTER_MS = 1_500;
/** 4: keys carry the server and account they were made under (thumbnailOwner). */
const INDEX_VERSION = 4;

const PENDING: ThumbnailState = { status: "pending" };
const NONE: ThumbnailState = { status: "none" };

const folder = () => `${__native.env.caches}/file-thumbnails`;
const indexPath = () => `${folder()}/index.json`;

type Stored = { kind: "image"; file: string; page?: number } | { kind: "text"; text: string } | { kind: "audio"; peaks: number[] };
type Kept = { version: number; thumbnail: Stored };

let kept: Map<string, Kept> | null = null;
const states = new Map<string, ThumbnailState>();
const failed = new Map<string, number>();
/** Files that have no picture (an Office document Android can't draw), by the version found so: not downloaded again for it. */
const pictureless = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
const queue: { id: string; version: number; run: () => Promise<Thumbnail | null> }[] = [];
const running = new Set<string>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

const keptEntries = (): Map<string, Kept> => {
  if (kept) return kept;
  kept = new Map();
  try {
    const parsed = JSON.parse(__native.readText(indexPath()) ?? "{}") as { version?: number; entries?: [string, Kept][] };
    if (parsed.version === INDEX_VERSION && Array.isArray(parsed.entries)) for (const [id, entry] of parsed.entries) kept.set(id, entry);
    else if (parsed.version !== undefined) dropUnownedPictures();
  } catch {}
  return kept;
};

/** An older index's pictures were kept by Drive path alone, whoever's they were: gone, never shown to whoever signs in next. */
const dropUnownedPictures = () => {
  for (const name of __native.listFiles?.(folder()) ?? []) if (name !== "index.json") __native.removeFile(`${folder()}/${name}`);
};

/**
 * Whose Drive a thumbnail is of: this server and its signed-in account (diagnostics' owner tag).
 * Two accounts on one phone can have files at the same path; a picture is only ever found again
 * under the account it was made for. Null while the session is unknown or signed out: no Drive.
 */
const thumbnailOwner = (): string | null => diagnosticsOwner() ?? null;
const thumbnailId = (owner: string, kind: ThumbnailKind, drivePath: string) => `${owner}|${kind}|${drivePath}`;

const save = () => {
  saveTimer = null;
  const payload = JSON.stringify({ version: INDEX_VERSION, entries: [...keptEntries()] });
  if (__native.writeFileLater) __native.writeFileLater(indexPath(), payload);
  else __native.writeFile(indexPath(), payload);
};

const stored = (thumbnail: Thumbnail): Stored =>
  thumbnail.kind === "image" ? { kind: "image", file: thumbnail.path.slice(thumbnail.path.lastIndexOf("/") + 1), ...(thumbnail.page ? { page: thumbnail.page } : {}) } : thumbnail;

const restored = (thumbnail: Stored): Thumbnail => (thumbnail.kind === "image" ? { kind: "image", path: `${folder()}/${thumbnail.file}`, ...(thumbnail.page ? { page: thumbnail.page } : {}) } : thumbnail);

/** The picture this cache keeps for a Drive image, if any (the file viewer's strip shows it). */
export const keptDrivePicture = (drivePath: string): string | null => {
  const owner = thumbnailOwner();
  if (!owner) return null;
  const known = keptEntries().get(thumbnailId(owner, "image", drivePath))?.thumbnail;
  return known?.kind === "image" ? `${folder()}/${known.file}` : null;
};

const keep = (id: string, version: number, thumbnail: Thumbnail) => {
  const entries = keptEntries();
  entries.delete(id);
  entries.set(id, { version, thumbnail: stored(thumbnail) });
  while (entries.size > MAX_KEPT) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  saveTimer ??= setTimeout(save, SAVE_AFTER_MS);
};

const hashOf = (value: string): string => {
  let hash = 5381;
  let mix = 52711;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    hash = (hash * 33) ^ code;
    mix = (mix * 31) ^ (code + index);
  }
  return `${(hash >>> 0).toString(16)}${(mix >>> 0).toString(16)}`;
};

const publish = (id: string, state: ThumbnailState) => {
  states.set(id, state);
  for (const listener of listeners.get(id) ?? []) listener();
};

const pathFor = (id: string, version: number, extension: string) => `${folder()}/${hashOf(`${id}|${version}`)}.${extension}`;

/** A file's bytes into the cache folder, or null when it is empty or larger than `max`. */
const fetchTo = async (url: string, path: string, max: number): Promise<string | null> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > max) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > max) return null;
  return __native.writeFile(path, bytes) ? path : null;
};

const download = async (url: string, id: string, version: number, extension: string): Promise<Thumbnail | null> => {
  const path = await fetchTo(url, pathFor(id, version, extension), MAX_IMAGE_BYTES);
  return path ? { kind: "image", path } : null;
};

/** Pictures the engine can't decode itself (HEIC, AVIF), drawn by Quick Look as for documents. */
const QUICK_LOOK_IMAGES = new Set(["heic", "heif", "avif", "tif", "tiff"]);

/** Quick Look's picture of a downloaded file, written beside it as a JPEG; the download is dropped. */
const quickLook = async (source: string, id: string, version: number): Promise<{ path: string; aspect: number } | null> => {
  const out = pathFor(id, version, "jpg");
  try {
    const result = await phoneRequest<{ path: string; width: number; height: number }>("media.thumbnail", { path: source, out, ...TILE });
    return { path: result.path, aspect: result.height > 0 ? result.width / result.height : 1 };
  } catch {
    return null;
  } finally {
    __native.removeFile(source);
  }
};

const load = async (kind: ThumbnailKind, drivePath: string, id: string, version: number, extension: string): Promise<Thumbnail | null> => {
  if (kind === "image") {
    const { url } = await backendClient.call("drive.fileUrl", { path: drivePath });
    if (QUICK_LOOK_IMAGES.has(extension)) {
      const source = await fetchTo(url, pathFor(id, version, `src.${extension}`), MAX_IMAGE_BYTES);
      const picture = source ? await quickLook(source, id, version) : null;
      return picture ? { kind: "image", path: picture.path } : null;
    }
    return await download(url, id, version, extension || "img");
  }
  if (kind === "video") {
    // Streamed: AVFoundation reads only what the frame needs from the signed link.
    const { url } = await backendClient.call("drive.fileUrl", { path: drivePath });
    const poster = await phoneRequest<{ path: string }>("media.videoPoster", { url, out: pathFor(id, version, "jpg"), ...TILE });
    return { kind: "image", path: poster.path };
  }
  if (kind === "audio") {
    const { url } = await backendClient.call("drive.fileUrl", { path: drivePath });
    const source = await fetchTo(url, pathFor(id, version, `src.${extension || "audio"}`), MAX_AUDIO_BYTES);
    if (!source) return null;
    try {
      const { peaks } = await phoneRequest<{ peaks: number[] }>("media.audioPeaks", { path: source, count: PEAKS });
      return peaks.length > 0 ? { kind: "audio", peaks } : null;
    } finally {
      __native.removeFile(source);
    }
  }
  if (kind === "document") {
    const { url } = await backendClient.call("drive.fileUrl", { path: drivePath });
    const source = await fetchTo(url, pathFor(id, version, `src.${extension}`), MAX_DOCUMENT_BYTES);
    const picture = source ? await quickLook(source, id, version) : null;
    return picture ? { kind: "image", path: picture.path, page: picture.aspect } : null;
  }
  if (kind === "html") {
    const preview = await backendClient.call("drive.pagePreview", { path: drivePath, shape: "page" }).catch(() => backendClient.call("drive.pagePreview", { path: drivePath }));
    return await download(preview.url, id, version, "jpg");
  }
  if (kind === "text") {
    const { url } = await backendClient.call("drive.fileUrl", { path: drivePath });
    const response = await fetch(url, { headers: { Range: `bytes=0-${TEXT_BYTES - 1}` } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    return { kind: "text", text: text.slice(0, TEXT_CHARS) };
  }
  return null;
};

const pump = () => {
  while (running.size < CONCURRENCY && queue.length > 0) {
    const job = queue.shift()!;
    running.add(job.id);
    void job
      .run()
      .then((thumbnail) => {
        if (!thumbnail) {
          pictureless.set(job.id, job.version);
          return publish(job.id, NONE);
        }
        keep(job.id, job.version, thumbnail);
        publish(job.id, { status: "ready", thumbnail });
      })
      .catch(() => {
        failed.set(job.id, Date.now());
        publish(job.id, NONE);
      })
      .finally(() => {
        running.delete(job.id);
        pump();
      });
  }
};

const request = (id: string, kind: ThumbnailKind, drivePath: string, version: number, extension: string) => {
  if (running.has(id) || queue.some((job) => job.id === id)) return;
  const known = keptEntries().get(id);
  if (known && known.version === version) {
    if (states.get(id)?.status !== "ready") publish(id, { status: "ready", thumbnail: restored(known.thumbnail) });
    return;
  }
  const state = states.get(id);
  if (state?.status === "ready" && known?.version === version) return;
  if (pictureless.get(id) === version) return;
  const failedAt = failed.get(id);
  if (failedAt && Date.now() - failedAt < RETRY_AFTER_MS) return;
  failed.delete(id);
  queue.push({ id, version, run: () => load(kind, drivePath, id, version, extension) });
  pump();
};

const subscribe = (id: string) => (listener: () => void) => {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(id);
  };
};

const subscribers = new Map<string, (listener: () => void) => () => void>();
const subscriberFor = (id: string) => {
  let fn = subscribers.get(id);
  if (!fn) subscribers.set(id, (fn = subscribe(id)));
  return fn;
};

const stateOf = (id: string, version: number): ThumbnailState => {
  const state = states.get(id);
  if (state) return state;
  const known = keptEntries().get(id);
  if (known && known.version === version) {
    const ready: ThumbnailState = { status: "ready", thumbnail: restored(known.thumbnail) };
    states.set(id, ready);
    return ready;
  }
  return PENDING;
};

/**
 * A Drive file's thumbnail. It loads once `wanted` (the file's row is near the screen), and what
 * loaded before shows at once, so a tile scrolled back to never flashes empty.
 */
const FADE_IN = { opacity: 0, dur: 0.14 } as const;

/** The fade for a thumbnail's picture: only when it arrives while its row is on screen. A row the
 * list mounts again as it scrolls (its overscan) shows its picture at once, without a flash. */
export function useThumbnailFade(ready: boolean): typeof FADE_IN | undefined {
  return useRef(!ready).current ? FADE_IN : undefined;
}

export function useFileThumbnail(kind: ThumbnailKind, drivePath: string, version: number, extension: string, wanted: boolean): ThumbnailState {
  const owner = thumbnailOwner();
  const id = owner ? thumbnailId(owner, kind, drivePath) : "";
  const loadable = kind !== "none" && !!owner;
  const state = useSyncExternalStore(subscriberFor(id), () => (loadable && drivePath ? stateOf(id, version) : NONE));
  useEffect(() => {
    if (!loadable || !drivePath || !wanted) return;
    request(id, kind, drivePath, version, extension);
  }, [drivePath, extension, id, kind, loadable, version, wanted]);
  return state;
}

/** Version of a thumbnail made for the file viewer's strip, which doesn't know the file's: the Files tab makes its own over it. */
const STRIP_VERSION = -1;

/**
 * The file viewer's strip's picture of a Drive file: what the Files tab keeps for it, else made
 * now the same way (a video's poster, a PDF's first page) and kept.
 */
const stripThumbnail = async (stripKind: "image" | "video" | "pdf", drivePath: string): Promise<string | null> => {
  const kind: ThumbnailKind = stripKind === "pdf" ? "document" : stripKind;
  const owner = thumbnailOwner();
  if (!owner) return null;
  const id = thumbnailId(owner, kind, drivePath);
  const known = keptEntries().get(id)?.thumbnail;
  if (known?.kind === "image") return `${folder()}/${known.file}`;
  const thumbnail = await load(kind, drivePath, id, STRIP_VERSION, fileExtension(drivePath));
  if (thumbnail?.kind !== "image") return null;
  if (!keptEntries().has(id)) keep(id, STRIP_VERSION, thumbnail);
  return thumbnail.path;
};

/** Leaving an account or server: its pictures go from the phone, not only out of reach. */
export const forgetFileThumbnails = (): void => {
  keptEntries().clear();
  states.clear();
  failed.clear();
  pictureless.clear();
  queue.length = 0;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  dropUnownedPictures();
  save();
};

setPhoneDrivePictures(keptDrivePicture);
setPhoneDriveThumbnails(stripThumbnail);
