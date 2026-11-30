import { polyPath, toPath, type Point } from "@/ui/stella-character/geometry";
import { BLEED, C, ORB_RING, SPARKLE_PATH } from "@/ui/stella-character/shapes";
import { VIEW_SPAN, type Particle, particleLook } from "@/ui/stella-character/rig-model";
import { bounceTransform, type Look } from "./sim";

export type Ink = { stops: readonly (readonly [string, number])[]; eye: string };
export type Rect = { x: number; y: number; w: number; h: number };

/** The rig's whole viewBox, in its units. */
export const VIEW: Rect = { x: -BLEED, y: -BLEED, w: VIEW_SPAN, h: VIEW_SPAN };

const ORB_PATH = toPath(ORB_RING);
const n = (v: number, d = 2) => {
  const s = v.toFixed(d);
  return s.includes(".") ? s.replace(/\.?0+$/, "") || "0" : s;
};

export const GLOW_STOPS: readonly (readonly [string, number, number])[] = [
  ["#4878db", 0.26, 0],
  ["#00aad8", 0.1, 0.55],
  ["#00aad8", 0, 1],
];

/** The gradients every drawing of the mark uses, by id: `i` the ink, `k` the core's light, `g` the glow. */
export function defsSvg(ink: Ink): string {
  const stops = ink.stops.map(([color, offset]) => `<stop offset="${offset}" stop-color="${color}"/>`).join("");
  return (
    `<linearGradient id="i" gradientUnits="userSpaceOnUse" x1="${n(C)}" y1="${n(C * 1.86)}" x2="${n(C)}" y2="${n(C * 0.14)}">${stops}</linearGradient>` +
    `<radialGradient id="k" gradientUnits="userSpaceOnUse" cx="${n(C)}" cy="${n(C)}" r="${n(C * 0.92)}">` +
    `<stop offset="0" stop-color="#fff" stop-opacity="0.26"/><stop offset="0.32" stop-color="#fff" stop-opacity="0.09"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="g">${GLOW_STOPS.map(([c, o, off]) => `<stop offset="${off}" stop-color="${c}" stop-opacity="${o}"/>`).join("")}</radialGradient>`
  );
}

export type Parts = { glow?: boolean; dots?: boolean; decor?: boolean; body?: boolean; eyes?: boolean };
const ALL: Parts = { glow: true, dots: true, decor: true, body: true, eyes: true };

const centred = (tx: number, ty: number, s: string) => `translate(${n(tx)} ${n(ty)}) ${s} translate(${n(-C)} ${n(-C)})`;

/** One drawing of the mark (or the `parts` of it) as the rig lays it out, in viewBox units; `id` keeps its clip paths apart from other drawings in the same document. */
export function lookSvg(look: Look, ink: Ink, id: string, parts: Parts = ALL, glow = true): string {
  const zoom = look.zoom === 1 ? "" : `translate(${n(C)} ${n(C)}) scale(${n(look.zoom, 4)}) translate(${n(-C)} ${n(-C)})`;
  const layer = (slot: number | null, body: string) => {
    if (!body) return "";
    let out = zoom ? `<g transform="${zoom}">${body}</g>` : body;
    const b = slot !== null ? look.bounce?.[slot] : undefined;
    if (b && (b.lift !== 0 || b.sx !== 1 || b.sy !== 1)) {
      const t = bounceTransform(slot!, look.zoom, b);
      out = `<g transform="translate(${n(t.ox)} ${n(t.oy - t.lift)}) scale(${n(t.sx, 4)} ${n(t.sy, 4)}) translate(${n(-t.ox)} ${n(-t.oy)})">${out}</g>`;
    }
    return out;
  };
  let out = "";
  const g = look.glow;
  if (parts.glow && glow && g) {
    out += layer(1, `<circle cx="${n(C)}" cy="${n(C)}" r="${n(C * 1.02)}" fill="url(#g)" opacity="${n(g.alpha, 3)}" transform="${centred(g.tx, g.ty, `scale(${n(g.scale, 4)})`)}"/>`);
  }
  if (parts.dots) {
    look.dots.forEach((d, i) => {
      if (d) out += layer(i === 0 ? 0 : 2, `<path d="${ORB_PATH}" fill="url(#i)" opacity="${n(d.opacity, 3)}" transform="${centred(d.x, d.y, `scale(${n(d.scale, 4)})`)}"/>`);
    });
  }
  if (parts.decor) {
    let decor = "";
    for (const s of look.sparks) decor += sparkSvg(s.x, s.y, (s.rotate * 180) / Math.PI, s.scale, s.opacity);
    const ringColor = ink.stops[2]?.[0] ?? "#4878db";
    for (const r of look.rings) decor += `<circle cx="${n(C)}" cy="${n(C)}" r="${n(r.r, 1)}" fill="none" stroke="${ringColor}" stroke-width="${n(r.strokeWidth)}" opacity="${n(r.opacity, 3)}"/>`;
    if (look.arc) decor += arcSvg(look.arc, ringColor);
    out += layer(null, decor);
  }
  if (parts.body || parts.eyes) out += layer(1, bodySvg(look, ink, id, parts));
  return out;
}

export function arcSvg(arc: NonNullable<Look["arc"]>, color: string) {
  return (
    `<circle cx="${n(C)}" cy="${n(C)}" r="${n(arc.r, 1)}" fill="none" stroke="${color}" stroke-width="${arc.strokeWidth}" ` +
    `stroke-dasharray="${n(arc.dash[0], 1)} ${n(arc.dash[1], 1)}" stroke-dashoffset="${n(arc.dashOffset, 1)}" stroke-linecap="round" opacity="${n(arc.opacity, 3)}"/>`
  );
}

const sparkSvg = (x: number, y: number, deg: number, scale: number, opacity: number) =>
  `<path d="${SPARKLE_PATH}" fill="url(#i)" opacity="${n(opacity, 3)}" transform="translate(${n(x, 1)} ${n(y, 1)}) rotate(${n(deg, 1)}) scale(${n(scale)})"/>`;

export function particlesSvg(particles: readonly Particle[]): string {
  let out = "";
  for (const p of particles) {
    const { alpha, size } = particleLook(p);
    out += sparkSvg(p.x, p.y, p.rot, size, alpha);
  }
  return out;
}

function bodySvg(look: Look, ink: Ink, id: string, parts: Parts): string {
  const b = look.body;
  const d = toPath(look.ring);
  let inner = "";
  const clip = look.sweep || (parts.eyes && look.eyes);
  if (clip) inner += `<clipPath id="c${id}"><path d="${d}"/></clipPath>`;
  if (parts.body) {
    inner += `<path d="${d}" fill="url(#i)"/><path d="${d}" fill="url(#k)"/>`;
    if (look.sweep) {
      const s = look.sweep;
      inner +=
        `<linearGradient id="s${id}" gradientUnits="userSpaceOnUse" x1="${n(C)}" x2="${n(C)}" y1="${n(s.y1, 1)}" y2="${n(s.y2, 1)}">` +
        `<stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.4"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
        `<g clip-path="url(#c${id})" opacity="${n(s.opacity, 3)}"><rect x="${-BLEED}" y="${-BLEED}" width="${n(VIEW_SPAN)}" height="${n(VIEW_SPAN)}" fill="url(#s${id})"/></g>`;
    }
  }
  if (parts.eyes && look.eyes) inner += eyesSvg(look.eyes, ink.eye, `c${id}`);
  if (!inner) return "";
  const transform = centred(b.tx, b.ty, `rotate(${n(b.rot)}) scale(${n(b.sx, 4)} ${n(b.sy, 4)})`);
  return `<g transform="${transform}"${b.alpha < 0.999 ? ` opacity="${n(b.alpha, 3)}"` : ""}>${inner}</g>`;
}

export const eyesSvg = (eyes: readonly (readonly Point[])[], color: string, clip?: string) =>
  `<g${clip ? ` clip-path="url(#${clip})"` : ""}>${eyes.map((e) => `<path d="${polyPath(e)}" fill="${color}"/>`).join("")}</g>`;

/** The bounds of `pts` in viewBox units, widened by `pad`. */
export function boundsOf(sets: Iterable<readonly Point[]>, pad: number): Rect {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const pts of sets)
    for (const [x, y] of pts) {
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  if (!Number.isFinite(x0)) return { x: C, y: C, w: 1, h: 1 };
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
}

export type SheetLayout = { cols: number; rows: number; cellW: number; cellH: number; pitchX: number; pitchY: number; w: number; h: number };

/** The engine rasterizes a vector at twice its size in points, at most this many pixels a side. */
const MAX_RASTER_SIDE = 4096;

/**
 * A pitch at least `cell + gap` points that lands on whole pixels both in the engine's 2x raster
 * and on screen at `dpr`, so every cell of a sheet is sampled the same way.
 */
function pitchFor(cell: number, dpr: number): number {
  const min = cell + 1.5;
  for (let p = Math.ceil(min * 2) / 2; p < min + 12; p += 0.5) {
    const device = p * dpr;
    if (Math.abs(device - Math.round(device)) < 1e-4) return p;
  }
  return Math.ceil(min);
}

export function layoutSheet(count: number, cellW: number, cellH: number, dpr: number): SheetLayout {
  const pitchX = pitchFor(cellW, dpr);
  const pitchY = pitchFor(cellH, dpr);
  const maxSide = MAX_RASTER_SIDE / 2;
  const maxCols = Math.max(1, Math.floor(maxSide / pitchX));
  const cols = Math.min(count, maxCols, Math.max(1, Math.ceil(Math.sqrt((count * pitchY) / pitchX))));
  const rows = Math.ceil(count / cols);
  return { cols, rows, cellW, cellH, pitchX, pitchY, w: cols * pitchX, h: rows * pitchY };
}

/** Where cell `i` sits in a sheet, in points. */
export const cellAt = (l: SheetLayout, i: number) => ({ x: (i % l.cols) * l.pitchX, y: Math.floor(i / l.cols) * l.pitchY });

/** Cells (each drawn in viewBox units and cropped to `crop`) laid out as one SVG sheet in points. */
export function sheetSvg(cells: readonly string[], layout: SheetLayout, crop: Rect, defs: string): string {
  const view = `${n(crop.x, 3)} ${n(crop.y, 3)} ${n(crop.w, 3)} ${n(crop.h, 3)}`;
  let body = "";
  cells.forEach((cell, i) => {
    const { x, y } = cellAt(layout, i);
    body += `<svg x="${n(x, 3)}" y="${n(y, 3)}" width="${n(layout.cellW, 3)}" height="${n(layout.cellH, 3)}" viewBox="${view}">${cell}</svg>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n(layout.w, 3)}" height="${n(layout.h, 3)}" viewBox="0 0 ${n(layout.w, 3)} ${n(layout.h, 3)}"><defs>${defs}</defs>${body}</svg>`;
}

/** One drawing in an SVG document of its own, sized `w`×`h` points. */
export const singleSvg = (cell: string, crop: Rect, defs: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(crop.x, 3)} ${n(crop.y, 3)} ${n(crop.w, 3)} ${n(crop.h, 3)}"><defs>${defs}</defs>${cell}</svg>`;
