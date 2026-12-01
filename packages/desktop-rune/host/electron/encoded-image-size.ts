type Size = { width: number; height: number };

export const pngSize = (b: Uint8Array): Size | null =>
  b.length > 24 && b[0] === 0x89 && b[1] === 0x50
    ? { width: new DataView(b.buffer, b.byteOffset).getUint32(16), height: new DataView(b.buffer, b.byteOffset).getUint32(20) }
    : null;

export const jpegSize = (b: Uint8Array): Size | null => {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1]!;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]! };
    }
    i += 2 + len;
  }
  return null;
};

export const encodedImageSize = (bytes: Uint8Array): Size | null => pngSize(bytes) ?? jpegSize(bytes);

/** Whether a JPEG's EXIF orientation (5–8) turns it on its side, as decoders that apply it draw it. */
function jpegTurned(b: Uint8Array): boolean {
  let i = 2;
  while (i + 4 < b.length && b[i] === 0xff) {
    const marker = b[i + 1]!;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (marker === 0xda) return false;
    if (marker === 0xe1 && len > 16 && String.fromCharCode(...b.subarray(i + 4, i + 8)) === "Exif") {
      const tiff = i + 10;
      const view = new DataView(b.buffer, b.byteOffset);
      if (tiff + 8 > b.length) return false;
      const little = b[tiff] === 0x49;
      const u16 = (at: number) => (at + 2 <= b.length ? view.getUint16(at, little) : 0);
      const ifd = tiff + (tiff + 8 <= b.length ? view.getUint32(tiff + 4, little) : 0);
      const count = u16(ifd);
      for (let e = 0; e < count; e++) {
        const at = ifd + 2 + e * 12;
        if (u16(at) === 0x0112) return u16(at + 8) >= 5 && u16(at + 8) <= 8;
      }
      return false;
    }
    i += 2 + len;
  }
  return false;
}

const gifSize = (b: Uint8Array): Size | null =>
  b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 ? { width: b[6]! | (b[7]! << 8), height: b[8]! | (b[9]! << 8) } : null;

function webpSize(b: Uint8Array): Size | null {
  if (b.length < 30 || String.fromCharCode(...b.subarray(0, 4)) !== "RIFF" || String.fromCharCode(...b.subarray(8, 12)) !== "WEBP") return null;
  const chunk = String.fromCharCode(...b.subarray(12, 16));
  if (chunk === "VP8X") return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
  if (chunk === "VP8L") {
    const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
  }
  if (chunk === "VP8 ") return { width: (b[26]! | (b[27]! << 8)) & 0x3fff, height: (b[28]! | (b[29]! << 8)) & 0x3fff };
  return null;
}

/** An SVG's own size: its `width` and `height` in px, else its viewBox. */
function svgSize(b: Uint8Array): Size | null {
  const head = new TextDecoder().decode(b.subarray(0, 4096));
  const tag = /<svg\b[^>]*>/iu.exec(head)?.[0];
  if (!tag) return null;
  const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, "iu").exec(tag)?.[1];
  const px = (v: string | undefined) => (v && /^\s*[\d.]+\s*(px)?\s*$/iu.test(v) ? Number.parseFloat(v) : undefined);
  const w = px(attr("width"));
  const h = px(attr("height"));
  if (w && h) return { width: w, height: h };
  const box = attr("viewBox")?.trim().split(/[\s,]+/u).map(Number);
  if (box?.length === 4 && box[2]! > 0 && box[3]! > 0) return w ? { width: w, height: (w * box[3]!) / box[2]! } : h ? { width: (h * box[2]!) / box[3]!, height: h } : { width: box[2]!, height: box[3]! };
  return null;
}

/** The size an image's bytes draw at, read from their header alone: PNG, JPEG (upright, by its EXIF orientation), GIF, WebP and SVG. */
export function naturalImageSize(b: Uint8Array): Size | null {
  const jpeg = jpegSize(b);
  if (jpeg) return jpegTurned(b) ? { width: jpeg.height, height: jpeg.width } : jpeg;
  const size = pngSize(b) ?? gifSize(b) ?? webpSize(b) ?? svgSize(b);
  return size && size.width > 0 && size.height > 0 ? size : null;
}
