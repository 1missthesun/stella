// Compact canvas draw-command representation shared by the in-VM runtime (`runtime/runtime.js`)
// and every platform renderer (Rune desktop/web `ViewCanvas.tsx` reads the flat integer array
// directly with zero intermediate allocations; mobile decodes it into legacy command tuples).
//
// Format (`$: 2`):
//   `a`: flat integer array of opcodes, fixed-point coordinates (1/100 pt for positions/sizes,
//        1/1000 for rotate/scale/alpha), and pool indices (-1 = none). Keeping every element an
//        integer avoids per-number heap allocations in PsychoScript's JSON writer.
//   `p`: optional pool of deduplicated fill color strings, arbitrary strings (path d, text,
//        image src, clear color), and non-trivial style objects.
//
// Opcodes:
//   1: circle fill-only    [1, x100, y100, r100, colorIdx]
//   2: circle styled       [2, x100, y100, r100, styleIdx]
//   3: rect fill-only      [3, x100, y100, w100, h100, colorIdx]
//   4: rect styled         [4, x100, y100, w100, h100, styleIdx]
//   5: ellipse fill-only   [5, x100, y100, rx100, ry100, colorIdx]
//   6: ellipse styled      [6, x100, y100, rx100, ry100, styleIdx]
//   7: line                [7, x1_100, y1_100, x2_100, y2_100, styleIdx]
//   8: path                [8, dIdx, styleIdx]
//   9: polyline            [9, styleIdx, count, p0_100, p1_100, ...]
//  10: text                [10, textIdx, x100, y100, styleIdx]
//  11: image               [11, srcIdx, x100, y100, w100, h100]
//  12: save                [12]
//  13: restore             [13]
//  14: translate           [14, x100, y100]
//  15: rotate              [15, rad1000]
//  16: scale               [16, sx1000, sy1000]
//  17: alpha               [17, a1000]
//  18: clear               [18, colorIdx]

export const CANVAS_OP = {
  CIRCLE_FILL: 1,
  CIRCLE: 2,
  RECT_FILL: 3,
  RECT: 4,
  ELLIPSE_FILL: 5,
  ELLIPSE: 6,
  LINE: 7,
  PATH: 8,
  POLY: 9,
  TEXT: 10,
  IMAGE: 11,
  SAVE: 12,
  RESTORE: 13,
  TRANSLATE: 14,
  ROTATE: 15,
  SCALE: 16,
  ALPHA: 17,
  CLEAR: 18,
} as const;

export type CompactCanvasCommands = {
  $: 2;
  a: number[];
  p?: unknown[];
};

export function isCompactCanvasCommands(value: unknown): value is CompactCanvasCommands {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as { $?: unknown }).$ === 2 &&
    Array.isArray((value as { a?: unknown }).a)
  );
}

const EMPTY_STYLE: Record<string, unknown> = {};

/** Converts either legacy tuple commands or compact flat canvas commands into legacy tuples. */
export function decodeCanvasCommands(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (!isCompactCanvasCommands(raw)) return [];
  const a = raw.a;
  const pool = Array.isArray(raw.p) ? raw.p : [];
  const styleAt = (idx: number) => (idx >= 0 && idx < pool.length && pool[idx] && typeof pool[idx] === "object" ? pool[idx] : EMPTY_STYLE);
  const strAt = (idx: number) => (idx >= 0 && idx < pool.length ? String(pool[idx] ?? "") : "");
  const len = a.length;
  const out: unknown[] = [];
  let i = 0;
  while (i < len) {
    const op = a[i++];
    switch (op) {
      case 1:
        out.push(["circle", a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, { fill: strAt(a[i++]!) }]);
        break;
      case 2:
        out.push(["circle", a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, styleAt(a[i++]!)]);
        break;
      case 3:
        out.push(["rect", a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, { fill: strAt(a[i++]!) }]);
        break;
      case 4:
        out.push(["rect", a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, styleAt(a[i++]!)]);
        break;
      case 5:
        out.push(["ellipse", a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, { fill: strAt(a[i++]!) }]);
        break;
      case 6:
        out.push(["ellipse", a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, styleAt(a[i++]!)]);
        break;
      case 7:
        out.push(["line", a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, styleAt(a[i++]!)]);
        break;
      case 8:
        out.push(["path", strAt(a[i++]!), styleAt(a[i++]!)]);
        break;
      case 9: {
        const sIdx = a[i++]!;
        const count = a[i++]!;
        const pts: number[] = new Array(count);
        for (let j = 0; j < count; j++) pts[j] = a[i++]! * 0.01;
        out.push(["poly", pts, styleAt(sIdx)]);
        break;
      }
      case 10:
        out.push(["text", strAt(a[i++]!), a[i++]! * 0.01, a[i++]! * 0.01, styleAt(a[i++]!)]);
        break;
      case 11:
        out.push(["image", strAt(a[i++]!), a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01, a[i++]! * 0.01]);
        break;
      case 12:
        out.push(["save"]);
        break;
      case 13:
        out.push(["restore"]);
        break;
      case 14:
        out.push(["translate", a[i++]! * 0.01, a[i++]! * 0.01]);
        break;
      case 15:
        out.push(["rotate", a[i++]! * 0.001]);
        break;
      case 16:
        out.push(["scale", a[i++]! * 0.001, a[i++]! * 0.001]);
        break;
      case 17:
        out.push(["alpha", a[i++]! * 0.001]);
        break;
      case 18: {
        const idx = a[i++]!;
        out.push(["clear", idx >= 0 && idx < pool.length ? pool[idx] : null]);
        break;
      }
      default:
        return out;
    }
  }
  return out;
}
