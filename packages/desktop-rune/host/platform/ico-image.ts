// Windows .ico files read without photon: the entry photon's decoder would pick (the largest, then
// the deepest), as PNG bytes. Its PNG entries pass through; 32-bit BMP entries become PNG through
// node:zlib. Anything else (palette or 24-bit entries) returns null and the caller decodes with
// photon. The tray reads the app's .ico at every Windows start: this keeps photon's WebAssembly
// (compiled and run without a JIT in Stella's one executable) off the boot path.

import { crc32, deflateSync } from "node:zlib";

type Size = { width: number; height: number };
type Entry = { width: number; height: number; bitCount: number; offset: number; length: number };

const isIco = (b: Uint8Array): boolean => b.length >= 22 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0;

const largestEntry = (b: Uint8Array): Entry | null => {
  if (!isIco(b)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = view.getUint16(4, true);
  let best: Entry | null = null;
  for (let i = 0; i < count; i++) {
    const at = 6 + 16 * i;
    if (at + 16 > b.length) return null;
    const entry: Entry = {
      width: b[at] || 256,
      height: b[at + 1] || 256,
      bitCount: view.getUint16(at + 6, true),
      length: view.getUint32(at + 8, true),
      offset: view.getUint32(at + 12, true),
    };
    if (entry.offset + entry.length > b.length || entry.length < 8) return null;
    if (!best || entry.width * entry.height > best.width * best.height || (entry.width * entry.height === best.width * best.height && entry.bitCount > best.bitCount)) best = entry;
  }
  return best;
};

const isPng = (b: Uint8Array): boolean => b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** The size of the entry an .ico shows at its largest, or null when the bytes aren't an .ico. */
export const icoSize = (b: Uint8Array): Size | null => {
  const entry = largestEntry(b);
  if (!entry) return null;
  const data = b.subarray(entry.offset, entry.offset + entry.length);
  if (isPng(data)) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  return { width: entry.width, height: entry.height };
};

const chunk = (type: string, data: Uint8Array): Buffer => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
  return out;
};

/** RGBA pixels (row-major, top-down) as an 8-bit RGBA PNG. */
export const encodePngRgba = (pixels: Uint8Array, width: number, height: number): Buffer => {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
};

/** A 32-bit BI_RGB icon bitmap (BITMAPINFOHEADER, bottom-up BGRA, then the AND mask) as RGBA. */
const dib32ToRgba = (d: Uint8Array): { pixels: Uint8Array; width: number; height: number } | null => {
  if (d.length < 40) return null;
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const headerSize = view.getUint32(0, true);
  const width = view.getInt32(4, true);
  const fullHeight = view.getInt32(8, true);
  const bitCount = view.getUint16(14, true);
  const compression = view.getUint32(16, true);
  // Icon bitmaps are bottom-up with the AND mask counted in their height.
  if (headerSize < 40 || bitCount !== 32 || compression !== 0 || width <= 0 || fullHeight <= 0 || fullHeight % 2 !== 0) return null;
  const height = fullHeight / 2;
  const stride = width * 4;
  const maskStride = Math.ceil(width / 32) * 4;
  const start = headerSize;
  if (start + stride * height > d.length) return null;
  const pixels = new Uint8Array(stride * height);
  let anyAlpha = false;
  for (let y = 0; y < height; y++) {
    const from = start + (height - 1 - y) * stride;
    const to = y * stride;
    for (let x = 0; x < stride; x += 4) {
      pixels[to + x] = d[from + x + 2]!;
      pixels[to + x + 1] = d[from + x + 1]!;
      pixels[to + x + 2] = d[from + x]!;
      const alpha = d[from + x + 3]!;
      pixels[to + x + 3] = alpha;
      if (alpha !== 0) anyAlpha = true;
    }
  }
  if (!anyAlpha) {
    // No alpha in the color bits: the AND mask says which pixels are transparent.
    const mask = start + stride * height;
    const haveMask = mask + maskStride * height <= d.length;
    for (let y = 0; y < height; y++) {
      const row = mask + (height - 1 - y) * maskStride;
      for (let x = 0; x < width; x++) {
        const transparent = haveMask && ((d[row + (x >> 3)]! >> (7 - (x & 7))) & 1) === 1;
        pixels[y * stride + x * 4 + 3] = transparent ? 0 : 255;
      }
    }
  }
  return { pixels, width, height };
};

/** The .ico's largest entry as PNG bytes, or null when it isn't an .ico this reads (decode it with photon then). */
export const icoToPng = (b: Uint8Array): Buffer | null => {
  const entry = largestEntry(b);
  if (!entry) return null;
  const data = b.subarray(entry.offset, entry.offset + entry.length);
  if (isPng(data)) return Buffer.from(data);
  const rgba = dib32ToRgba(data);
  return rgba ? encodePngRgba(rgba.pixels, rgba.width, rgba.height) : null;
};
