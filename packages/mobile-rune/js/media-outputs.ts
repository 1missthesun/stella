// The phone's `media.saveOutput` and the reading back of what it saved. A generated picture, video or
// recording comes back from its media job as a link; on a computer Electron downloads it into the
// user's Stella folder (desktop/electron/ipc/media-handlers) and the chat's card shows that file.
// The phone had neither half, so a card whose job finished in the cloud stayed on "Generating
// image…" for good. Here the file goes into the app's Documents, named by its job as on a
// computer (`<jobId>_<n>.<ext>`), so the same job opened again finds its file without a download.
// desktop-ui's media-output.ts and use-display-file-data.ts reach this through
// `globalThis.__stellaMediaOutputs` (js/build.ts).

type SaveResult = { ok: boolean; path?: string; error?: string };
type ReadResult = { bytes: Uint8Array; mimeType: string; truncated: boolean; missing: false };

const folder = () => `${__native.env.documents}/media-outputs`;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  avif: "image/avif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  pdf: "application/pdf",
};

const mimeOf = (path: string): string =>
  MIME_BY_EXT[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

/** Only a plain file name: the job's id and an extension, nothing that could leave the folder. */
const safeName = (fileName: string): string | null => {
  const name = fileName.replace(/[^A-Za-z0-9._-]/g, "_");
  return name && name !== "." && name !== ".." && !name.startsWith(".") ? name : null;
};

const dataUriBytes = (uri: string): Uint8Array | null => {
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const meta = uri.slice(5, comma);
  const body = uri.slice(comma + 1);
  if (!meta.endsWith(";base64")) return new TextEncoder().encode(decodeURIComponent(body));
  const raw = atob(body);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
};

const inFlight = new Map<string, Promise<SaveResult>>();

const download = async (url: string, path: string): Promise<SaveResult> => {
  let bytes: Uint8Array | null;
  if (url.startsWith("data:")) {
    bytes = dataUriBytes(url);
  } else {
    const response = await fetch(url);
    if (!response.ok) return { ok: false, error: `The file didn't download (HTTP ${response.status}).` };
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (!bytes || bytes.length === 0) return { ok: false, error: "The file was empty." };
  // `writeFile` creates the folder and writes atomically on both phones, so a card never reads half a file.
  if (!__native.writeFile(path, bytes)) return { ok: false, error: "The file couldn't be saved on this phone." };
  return { ok: true, path };
};

const saveOutput = (url: string, fileName: string): Promise<SaveResult> => {
  const name = safeName(fileName);
  if (!name) return Promise.resolve({ ok: false, error: "Not a file name." });
  const path = `${folder()}/${name}`;
  if (__native.fileSize(path) > 0) return Promise.resolve({ ok: true, path });
  const running = inFlight.get(path);
  if (running) return running;
  const saving = download(url, path)
    .catch((caught: unknown): SaveResult => ({ ok: false, error: caught instanceof Error ? caught.message : String(caught) }))
    .finally(() => inFlight.delete(path));
  inFlight.set(path, saving);
  return saving;
};

const SAVED_IN = "/media-outputs/";

/** Where a saved file is now. iOS moves the app's data folder on an update (and a reinstall), so a
 * path remembered before it (an open viewer, a chat's card) names the old folder: the file is found
 * by its name in today's. */
const currentPath = (path: string): string | null => {
  if (path.includes("/../")) return null;
  if (path.startsWith(`${folder()}/`)) return path;
  const at = path.lastIndexOf(SAVED_IN);
  if (at < 0) return null;
  const name = path.slice(at + SAVED_IN.length);
  return name && safeName(name) === name ? `${folder()}/${name}` : null;
};

/** A file this saved, for the card to show; null for any other path (those are read from the Drive). */
const read = (remembered: string, maxBytes?: number): ReadResult | null => {
  const path = currentPath(remembered);
  if (!path) return null;
  const size = __native.fileSize(path);
  if (size <= 0) return null;
  const limit = maxBytes !== undefined && maxBytes < size ? maxBytes : size;
  const bytes = limit < size ? __native.readFileRange(path, 0, limit) : __native.readFile(path);
  if (!bytes) return null;
  return { bytes, mimeType: mimeOf(path), truncated: limit < size, missing: false };
};

/** Where a file this saved is now (`currentPath`), or null for any other path. */
const resolve = (remembered: string): string | null => {
  const path = currentPath(remembered);
  return path && __native.fileSize(path) >= 0 ? path : null;
};

/** Deletes every file this saved (leaving an account: the next one never opens the last one's). */
export const forgetMediaOutputs = (): void => {
  for (const name of __native.listFiles?.(folder()) ?? []) __native.removeFile(`${folder()}/${name}`);
};

export const phoneMediaOutputs = { saveOutput, read, resolve };
