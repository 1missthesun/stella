// The value axis every platform's `<Chart>` draws (desktop and web ui/views/ViewChart.tsx, mobile
// src/views/ViewChart.tsx), so a chart reads the same everywhere.

/** Steps an axis may use, per power of ten. */
const STEPS = [1, 2, 2.5, 5];
/** Most intervals an axis draws; the tightest nice step within this wins. */
const MAX_INTERVALS = 5;

const clean = (v: number) => Number.parseFloat(v.toPrecision(12));

/**
 * Nice ticks from the first at or below `min` to the last at or above `max`: the smallest round
 * step (1, 2, 2.5 or 5 × 10ⁿ) that covers the data in at most five intervals, so the axis ends at
 * the first round value past the data rather than a whole step or two beyond it.
 */
export function niceTicks(min: number, max: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  let lo = Math.min(min, max);
  let hi = Math.max(min, max);
  if (lo === hi) {
    if (lo === 0) return [0, 1];
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  const span = hi - lo;
  const exp = Math.floor(Math.log10(span / MAX_INTERVALS));
  for (let e = exp; e <= exp + 2; e++) {
    for (const m of STEPS) {
      const step = m * 10 ** e;
      const first = Math.floor(clean(lo / step));
      const last = Math.ceil(clean(hi / step));
      if (last - first > MAX_INTERVALS) continue;
      const ticks: number[] = [];
      for (let i = first; i <= last; i++) ticks.push(clean(i * step));
      return ticks;
    }
  }
  return [lo, hi];
}

/**
 * The range a chart's value axis spans for `values` (each series' values, stacked totals
 * included): from zero unless the data sits well away from it (a line or scatter of 95…105 keeps
 * its detail), to the data's extremes, then out to nice ticks.
 */
export function chartAxis(values: readonly number[], options: { fromZero: boolean }): { ticks: number[]; min: number; max: number } {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return { ticks: [0, 1], min: 0, max: 1 };
  let lo = Math.min(...finite);
  let hi = Math.max(...finite);
  if (options.fromZero || (lo > 0 && lo < hi * 0.5)) lo = Math.min(lo, 0);
  if (options.fromZero || (hi < 0 && hi > lo * 0.5)) hi = Math.max(hi, 0);
  const ticks = niceTicks(lo, hi);
  return { ticks, min: ticks[0]!, max: ticks[ticks.length - 1]! };
}

/** A chart's kind and whether its bars run sideways: `horizontal`, `orientation: "horizontal"` or a type like "barh" / "horizontal-bar" / "column". */
export function chartKind(p: Record<string, unknown>): { type: "line" | "area" | "bar" | "pie" | "scatter"; horizontal: boolean } {
  const raw = String(p.type ?? "line").toLowerCase().replace(/[\s_]+/gu, "-");
  const sideways = p.horizontal === true || p.orientation === "horizontal" || p.layout === "horizontal" || raw === "barh" || raw === "hbar" || raw === "horizontal-bar" || raw === "bar-horizontal";
  const type = sideways || raw === "column" || raw === "bars" || raw === "histogram" ? "bar" : raw === "donut" || raw === "doughnut" ? "pie" : raw === "dot" || raw === "points" ? "scatter" : raw === "line" || raw === "area" || raw === "bar" || raw === "pie" || raw === "scatter" ? raw : "line";
  return { type, horizontal: sideways && type === "bar" };
}

/** The index whose x is nearest `x` (xs in drawing order). */
export function nearestIndex(xs: readonly number[], x: number): number {
  let best = 0;
  let gap = Infinity;
  for (let i = 0; i < xs.length; i++) {
    const d = Math.abs(xs[i]! - x);
    if (d < gap) {
      gap = d;
      best = i;
    }
  }
  return best;
}

/** A `<Sparkline>`'s numbers: `data` as numbers, or rows read at `y` (or their one numeric field). */
export function sparkValues(p: Record<string, unknown>): number[] {
  const data = Array.isArray(p.data) ? p.data : Array.isArray(p.values) ? p.values : [];
  const key = typeof p.y === "string" ? p.y : null;
  return data
    .map((d) => {
      if (typeof d === "number") return d;
      if (d && typeof d === "object") {
        const row = d as Record<string, unknown>;
        const v = key ? row[key] : Object.values(row).find((x) => typeof x === "number");
        return typeof v === "number" ? v : Number(v);
      }
      return Number(d);
    })
    .filter((v) => Number.isFinite(v));
}

/** A sparkline's shapes in a `w`×`h` box: the line, the area under it, bars, and the last point. */
export function sparkShapes(values: readonly number[], w: number, h: number, p: Record<string, unknown>): { line: string; area: string; bars: { x: number; y: number; w: number; h: number; negative: boolean }[]; last: { x: number; y: number } | null; zeroY: number } {
  const pad = 2;
  const lo0 = typeof p.min === "number" ? p.min : Math.min(...values);
  const hi0 = typeof p.max === "number" ? p.max : Math.max(...values);
  const bar = p.type === "bar";
  const lo = bar ? Math.min(0, lo0) : lo0;
  const hi = bar ? Math.max(0, hi0) : hi0;
  const span = hi - lo || 1;
  const yOf = (v: number) => pad + (h - pad * 2) * (1 - (v - lo) / span);
  const zeroY = yOf(Math.max(lo, Math.min(hi, 0)));
  if (values.length === 0) return { line: "", area: "", bars: [], last: null, zeroY };
  if (bar) {
    const band = w / values.length;
    const bw = Math.max(1, band * 0.7);
    const bars = values.map((v, i) => {
      const y = yOf(v);
      return { x: i * band + (band - bw) / 2, y: Math.min(y, zeroY), w: bw, h: Math.max(1, Math.abs(zeroY - y)), negative: v < 0 };
    });
    return { line: "", area: "", bars, last: null, zeroY };
  }
  const xOf = (i: number) => (values.length === 1 ? w / 2 : pad + ((w - pad * 2) * i) / (values.length - 1));
  const r = (v: number) => Math.round(v * 10) / 10;
  const pts = values.map((v, i) => [xOf(i), yOf(v)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${r(x)} ${r(y)}`).join("");
  const floor = h - pad;
  const area = `${line}L${r(pts[pts.length - 1]![0])} ${floor}L${r(pts[0]![0])} ${floor}Z`;
  const [lx, ly] = pts[pts.length - 1]!;
  return { line, area, bars: [], last: { x: lx, y: ly }, zeroY };
}
