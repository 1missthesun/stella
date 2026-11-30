// Shrinks a picked image off the host thread for Stella Views (`stella.pickFile` previews and
// `keepFile({ imageSize })`): decode with photon, turn it upright by its EXIF orientation, scale its
// long edge down and encode JPEG (PNG for images that may be see-through). Small images pass as they are.

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { applyExifOrientation } from "../../../runtime/kernel/shared/exif-orientation";

type Photon = typeof import("@silvia-odwyer/photon-node");

declare const self: Worker;

export type ImageJob = { id: number; path?: string; base64?: string; longEdge: number; quality: number; type: string };
/** `width`/`height`: what was encoded; `fullWidth`/`fullHeight`: the image itself, upright. */
export type ImageResult = { id: number; ok: true; width: number; height: number; fullWidth: number; fullHeight: number; type: string; base64: string } | { id: number; ok: false; error: string };

let photon: Photon | null = null;
const load = (): Photon => (photon ??= createRequire(path.join(import.meta.dir, "../../../desktop/package.json"))("@silvia-odwyer/photon-node") as Photon);

/** Types that can hold transparency, kept as PNG when shrunk. */
const ALPHA = new Set(["image/png", "image/gif", "image/webp"]);
/** An image at most this big that needs no shrinking is passed through untouched. */
const PASS_BYTES = 320 * 1024;

self.onmessage = (e: MessageEvent<ImageJob>) => {
  const job = e.data;
  try {
    const bytes = job.path ? new Uint8Array(readFileSync(job.path)) : Buffer.from(job.base64 ?? "", "base64");
    const p = load();
    let image = p.PhotonImage.new_from_byteslice(bytes);
    const w = image.get_width();
    const h = image.get_height();
    const scale = Math.min(1, job.longEdge / Math.max(w, h, 1));
    if (scale < 1) {
      const resized = p.resize(image, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), p.SamplingFilter.Lanczos3);
      image.free();
      image = resized;
    }
    const upright = applyExifOrientation(p, image, bytes);
    if (upright !== image) image.free();
    image = upright;
    const width = image.get_width();
    const height = image.get_height();
    const turned = (width > height) !== (w > h) && w !== h;
    const fullWidth = turned ? h : w;
    const fullHeight = turned ? w : h;
    let type: string;
    let out: Uint8Array;
    // PNG and GIF carry no EXIF turn, so small ones pass as they are (keeping transparency and animation).
    if (scale === 1 && bytes.length <= PASS_BYTES && (job.type === "image/png" || job.type === "image/gif")) {
      type = job.type || "image/jpeg";
      out = bytes;
    } else if (ALPHA.has(job.type)) {
      const png = image.get_bytes();
      if (png.length <= PASS_BYTES * 1.5) {
        type = "image/png";
        out = png;
      } else {
        type = "image/jpeg";
        out = image.get_bytes_jpeg(Math.round(job.quality * 100));
      }
    } else {
      type = "image/jpeg";
      out = image.get_bytes_jpeg(Math.round(job.quality * 100));
    }
    image.free();
    self.postMessage({ id: job.id, ok: true, width, height, fullWidth, fullHeight, type, base64: Buffer.from(out).toString("base64") } satisfies ImageResult);
  } catch (error) {
    self.postMessage({ id: job.id, ok: false, error: error instanceof Error ? error.message : String(error) } satisfies ImageResult);
  }
};
