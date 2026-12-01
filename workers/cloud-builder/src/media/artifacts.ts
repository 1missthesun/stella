import type { MediaModelKind } from "@stella/contracts/media-models";
import { sniffMediaInputType } from "./input-sniff.js";

/** A provider output file Stella copied into its own storage. */
export type SavedMediaFile = {
  sourceUrl: string;
  sizeBytes: number;
  /** The download's Content-Type, when it named a specific type. */
  servedType: string | null;
  /** The type the provider's result declared for the file. */
  declaredType: string | null;
  /** The file's first bytes. */
  head: Uint8Array;
};

export const SNIFF_BYTES = 16;

type FileKind = Exclude<MediaModelKind, "transcription">;

const FAMILY: Record<FileKind, string> = {
  image: "image",
  video: "video",
  music: "audio",
  speech: "audio",
  "3d": "model",
};

const EXTENSIONS: Record<string, readonly string[]> = {
  image: ["png", "jpg", "jpeg", "webp", "gif", "avif", "heic", "heif", "bmp"],
  video: ["mp4", "mov", "webm", "m4v", "mkv"],
  audio: ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"],
  model: ["glb", "gltf", "obj", "fbx", "usdz", "stl", "ply"],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const specificType = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const type = value.split(";")[0]!.trim().toLowerCase();
  return type && type !== "application/octet-stream" && type.includes("/") ? type : null;
};

const sniffType = (head: Uint8Array): string | null => {
  if (head.length >= 4 && String.fromCharCode(head[0]!, head[1]!, head[2]!, head[3]!) === "glTF") {
    return "model/gltf-binary";
  }
  return sniffMediaInputType(head) ?? null;
};

const familyOf = (type: string): string => type.split("/")[0] ?? "";

const extensionFamily = (url: string): string | null => {
  let path: string;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return null;
  }
  const extension = path.slice(path.lastIndexOf(".") + 1);
  if (!extension || extension === path) return null;
  return Object.entries(EXTENSIONS).find(([, list]) => list.includes(extension))?.[0] ?? null;
};

/**
 * The file's media family by the most authoritative evidence there is: its bytes, then the type it
 * was served with, then the type the provider declared, then its name.
 */
const fileFamily = (file: Pick<SavedMediaFile, "sourceUrl" | "servedType" | "declaredType" | "head">): string | null => {
  const sniffed = sniffType(file.head);
  if (sniffed) return familyOf(sniffed);
  const typed = file.servedType ?? file.declaredType;
  if (typed) return familyOf(typed);
  return extensionFamily(file.sourceUrl);
};

const isFileOfKind = (kind: FileKind, file: SavedMediaFile): boolean => {
  if (file.sizeBytes <= 0) return false;
  const family = fileFamily(file);
  // An ISO media file with a video brand often carries audio only (M4A written as `isom`).
  if (family === "video" && FAMILY[kind] === "audio") return true;
  return family === FAMILY[kind];
};

const transcriptOf = (payload: unknown): string | null =>
  isRecord(payload) && typeof payload.text === "string" && payload.text.trim() ? payload.text : null;

/** Whether a finished job delivered what its model makes: a saved, non-empty file of that kind, or a transcript. */
export const deliveredArtifact = (kind: MediaModelKind, saved: readonly SavedMediaFile[], payload: unknown): boolean =>
  kind === "transcription" ? transcriptOf(payload) !== null : saved.some((file) => isFileOfKind(kind, file));

/**
 * Whether a result that was never saved (it arrived after the job ended) names an output of the
 * model's kind: a file of that kind, or one whose kind its result doesn't say.
 */
export const resultNamesArtifact = (kind: MediaModelKind, payload: unknown): boolean => {
  if (kind === "transcription") return transcriptOf(payload) !== null;
  const wanted = FAMILY[kind];
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 8) return false;
    if (Array.isArray(value)) return value.some((entry) => visit(entry, depth + 1));
    if (!isRecord(value)) return false;
    const url = value.url;
    if (typeof url === "string" && /^(https?:|data:)/i.test(url)) {
      const declared = specificType(value.content_type) ?? (/^data:([^;,]+)/i.exec(url)?.[1]?.toLowerCase() ?? null);
      const family = declared ? familyOf(declared) : extensionFamily(url);
      if (family === null || family === wanted || (family === "video" && wanted === "audio")) return true;
    }
    return Object.values(value).some((entry) => visit(entry, depth + 1));
  };
  return visit(payload, 0);
};

export const servedTypeOf = (header: string | null): string | null => specificType(header);
export const declaredTypeOf = (value: unknown): string | null => specificType(value);
