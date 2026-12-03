// A view's `<Chart>`: line, area, bar (upright or horizontal), pie and scatter, drawn as vector
// paths sized to the space it has, with axis labels as text and a legend for several series.
// Pointing at the plot (or dragging across it) shows the exact values at that point. Also the
// axis-free `<Sparkline>`.
import { useRef, useState, type ReactNode } from "react";
import { chartAxis, chartKind, nearestIndex, sparkShapes, sparkValues } from "@stella/views/chart";
import { estimateTextWidth, formatAxis, formatValue } from "@stella/views/format";
import { fontSize, look, mix, radius as radii, useTokens, type Tokens } from "../theme";
import type { SurfacePointer } from "../rune";
import { onPhone } from "../shell/phone";
import type { Paint } from "./ViewRenderer";
import { useStill } from "./still";

const LABEL = look(fontSize.xs, 400, { lh: 1.3 });
const TITLE = look(fontSize.md, 600, { lh: 1.4 });
const TIP = look(fontSize.xs, 500, { lh: 1.35 });

type VPath = { d: string; fill?: string; stroke?: string; strokeWidth?: number; opacity?: number; cap?: "round" | "butt" };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

function palette(p: Record<string, unknown>, paint: Paint, t: Tokens): string[] {
  if (Array.isArray(p.colors) && p.colors.length) return (p.colors as string[]).map((c) => paint(c) ?? c);
  const base = [t.c.chart1, t.c.chart2, t.c.chart3, t.c.chart4, t.c.chart5];
  return [...base, ...base.map((c) => mix(c, 55, t.c.background))];
}

/**
 * The scrub point: which row the pointer is over, or null. On touch screens (`onPhone`), vertical
 * scroll gestures over a chart must not activate scrubbing or leave a tooltip stuck open: ignore
 * synthetic hover moves, require horizontal drag or a clean tap to scrub, and cancel on vertical pan.
 */
function useScrub() {
  const [at, setAt] = useState<number | null>(null);
  const phone = onPhone();
  const gesture = useRef<{ x: number; y: number; mode: "pending" | "scrub" | "scroll" } | null>(null);
  const handle = (e: SurfacePointer, indexFor: (e: SurfacePointer) => number) => {
    if (!phone) {
      if (e.kind === "leave") return setAt(null);
      return setAt(indexFor(e));
    }
    if (e.kind === "leave") {
      gesture.current = null;
      return;
    }
    if (e.kind === "down") {
      gesture.current = { x: e.x, y: e.y, mode: "pending" };
      return;
    }
    if (e.kind === "move") {
      if (e.buttons === 0 || !gesture.current) return;
      const g = gesture.current;
      if (g.mode === "scroll") return;
      const dx = Math.abs(e.x - g.x);
      const dy = Math.abs(e.y - g.y);
      if (g.mode === "pending") {
        if (dy > 6 && dy >= dx) {
          g.mode = "scroll";
          setAt((cur) => (cur === null ? cur : null));
          return;
        }
        if (dx > 6 && dx > dy) {
          g.mode = "scrub";
        } else {
          return;
        }
      }
      setAt(indexFor(e));
      return;
    }
    if (e.kind === "up") {
      const g = gesture.current;
      gesture.current = null;
      if (!g || g.mode === "scroll" || e.cancelled) return;
      if (g.mode === "pending") {
        const next = indexFor(e);
        setAt((cur) => (cur === next ? null : next));
      }
    }
  };
  return { at, handle };
}

/**
 * The value card at the scrubbed row: its x label, then each series' value. It sits right of `x`
 * (`x[1]`), or left of `x[0]` when the right has no room, so it never covers what it describes.
 */
function Tip({ t, title, rows, x, y, width }: { t: Tokens; title: string; rows: { color: string; name: string; value: string }[]; x: [number, number]; y: number; width: number }) {
  const left = width - x[1] < 150 && x[0] > 150;
  return (
    <col
      absolute={left ? { right: Math.max(0, width - x[0] + 10), top: y } : { left: Math.min(Math.max(0, x[1] + 10), Math.max(0, width - 150)), top: y }}
      px={8}
      py={6}
      gap={3}
      radius={radii.md}
      fill={t.c.overlayTop}
      border={t.c.borderBase}
      shadows={t.shadow.overlay}
      maxW={220}
      inert
      raise
    >
      <text {...TIP} weight={600} color={t.c.foreground} nowrap>{title}</text>
      {rows.map((r) => (
        <row key={r.name} gap={6} align="center">
          <box w={7} h={7} radius={4} fill={r.color} />
          {rows.length > 1 ? <text {...TIP} weight={400} color={t.c.textWeak} nowrap>{r.name}</text> : null}
          <text {...TIP} color={t.c.foreground} nowrap>{r.value}</text>
        </row>
      ))}
    </col>
  );
}

export function ViewChart({ p, paint }: { p: Record<string, unknown>; paint: Paint }) {
  const t = useTokens();
  const [width, setWidth] = useState(360);
  const still = useStill(p.data);
  const scrub = useScrub();
  const { type, horizontal } = chartKind(p);
  const data = (Array.isArray(p.data) ? p.data : []) as Record<string, unknown>[];
  const xKey = String(p.x ?? "x");
  const series = (Array.isArray(p.y) ? p.y : [p.y]).filter((s): s is string => typeof s === "string");
  const colors = palette(p, paint, t);
  const format = typeof p.format === "string" ? p.format : undefined;
  const fmt = (v: number, f?: string) => formatAxis(v, f, { currency: p.currency });
  const exact = (v: number) => (format ? formatValue(v, format, { currency: p.currency }) : formatValue(v, "number"));
  const xText = (v: unknown) => (typeof v === "number" ? fmt(v) : String(v ?? ""));
  const legend = (p.legend ?? series.length > 1) && type !== "pie";
  const title = typeof p.title === "string" ? p.title : null;
  const tipRows = (row: Record<string, unknown>) => series.map((s, i) => ({ color: colors[i % colors.length]!, name: s, value: exact(num(row[s])) }));

  const header = (
    <>
      {title ? <text {...TITLE} color={t.c.foreground}>{title}</text> : null}
      {legend ? (
        <row gap={12} wrap>
          {series.map((s, i) => (
            <row key={s} gap={6} align="center">
              <box w={8} h={8} radius={4} fill={colors[i % colors.length]} />
              <text {...LABEL} color={t.c.textWeak}>{s}</text>
            </row>
          ))}
        </row>
      ) : null}
    </>
  );
  const frame = (min: number, children: ReactNode) => (
    <col w="full" gap={8} onSize={(l: { w: number }) => setWidth(Math.max(min, l.w))}>
      {header}
      {children}
    </col>
  );

  // No data: the plot's floor alone, with no axis to read (ticks of nothing would be made up).
  const height0 = typeof p.height === "number" ? p.height : 200;
  const empty = data.length === 0 || series.length === 0 || (type === "pie" && data.every((row) => !(num(row[series[0]!]) > 0)));
  if (empty) {
    return frame(
      120,
      <col w="full" h={height0}>
        <vector w={width} h={height0} viewBox={[width, height0]} paths={[{ d: `M0 ${height0 - 1}H${width}`, stroke: t.c.border, strokeWidth: 1 }]} />
      </col>,
    );
  }

  if (type === "pie") {
    const height = height0;
    const key = series[0] ?? "value";
    const total = data.reduce((sum, row) => sum + Math.max(0, num(row[key])), 0) || 1;
    const r = Math.min(height, width) / 2 - 4;
    const cx = r + 4;
    const cy = height / 2;
    let angle = -Math.PI / 2;
    const paths = data.map((row, i) => {
      const share = Math.max(0, num(row[key])) / total;
      const a0 = angle;
      const a1 = angle + share * Math.PI * 2;
      angle = a1;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const x0 = cx + r * Math.cos(a0);
      const y0 = cy + r * Math.sin(a0);
      const x1 = cx + r * Math.cos(a1 - 1e-6);
      const y1 = cy + r * Math.sin(a1 - 1e-6);
      return { d: share >= 0.9999 ? `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z` : `M${cx} ${cy}L${x0} ${y0}A${r} ${r} 0 ${large} 1 ${x1} ${y1}Z`, fill: colors[i % colors.length], stroke: t.c.background, strokeWidth: 1.5 };
    });
    return frame(
      120,
      <row gap={16} align="center">
        <vector w={cx * 2} h={height} viewBox={[cx * 2, height]} paths={paths} cache={still} />
        <col gap={6} grow={1}>
          {data.map((row, i) => (
            <row key={i} gap={8} align="center">
              <box w={8} h={8} radius={4} fill={colors[i % colors.length]} />
              <text {...LABEL} size={fontSize.sm} color={t.c.foreground} grow={1}>{String(row[xKey] ?? "")}</text>
              <text {...LABEL} size={fontSize.sm} color={t.c.textWeak}>{`${Math.round((Math.max(0, num(row[key])) / total) * 100)}%`}</text>
            </row>
          ))}
        </col>
      </row>,
    );
  }

  const stacked = Boolean(p.stacked) && (type === "bar" || type === "area");
  const values: number[] = [];
  for (const row of data) {
    let acc = 0;
    for (const s of series) {
      const v = num(row[s]);
      acc += v;
      values.push(v);
      if (stacked) values.push(acc);
    }
  }

  if (horizontal) {
    // One band per row, top to bottom; labels in a column on the left, bars growing right.
    const band = Math.max(26, (stacked ? 1 : series.length) * 12 + 14);
    const axisH = 20;
    const height = typeof p.height === "number" ? p.height : data.length * band + axisH;
    const bandH = (height - axisH) / Math.max(1, data.length);
    const longest = data.reduce((n, row) => Math.max(n, estimateTextWidth(String(row[xKey] ?? ""), fontSize.sm)), 0);
    const labelW = Math.min(Math.round(width * 0.38), Math.max(28, Math.ceil(longest) + 12));
    const plotL = labelW;
    const plotW = Math.max(40, width - plotL - 8);
    const { ticks, min: vMin, max: vMax } = chartAxis(values, { fromZero: true });
    const xOf = (v: number) => plotL + ((v - vMin) / (vMax - vMin || 1)) * plotW;
    const paths: VPath[] = [];
    for (const tick of ticks) paths.push({ d: `M${xOf(tick)} 0V${height - axisH}`, stroke: t.c.border, strokeWidth: 1 });
    if (scrub.at !== null) paths.push({ d: `M0 ${scrub.at * bandH}h${width}v${bandH}h${-width}Z`, fill: mix(t.c.foreground, 5, "transparent") });
    const base = new Array<number>(data.length).fill(0);
    series.forEach((s, si) => {
      const color = colors[si % colors.length]!;
      const groupH = bandH * 0.68;
      const bh = stacked ? groupH : groupH / series.length;
      data.forEach((row, i) => {
        const v = num(row[s]);
        const y = i * bandH + (bandH - groupH) / 2 + (stacked ? 0 : bh * si);
        const x0 = xOf(stacked ? base[i]! : 0);
        const x1 = xOf(stacked ? base[i]! + v : v);
        const left = Math.min(x0, x1);
        const w = Math.max(1, Math.abs(x1 - x0));
        const r = Math.min(3, bh / 3, w / 2);
        paths.push({ d: `M${left} ${y}H${left + w - r}Q${left + w} ${y} ${left + w} ${y + r}V${y + bh - r}Q${left + w} ${y + bh} ${left + w - r} ${y + bh}H${left}Z`, fill: color });
        if (stacked) base[i]! += v;
      });
    });
    const at = scrub.at;
    const onPointer = (e: SurfacePointer) => scrub.handle(e, (ev) => Math.max(0, Math.min(data.length - 1, Math.floor(ev.y / bandH))));
    return frame(
      160,
      <col w="full" h={height}>
        <vector w={width} h={height} viewBox={[width, height]} paths={paths} cache={still} inert />
        {data.map((row, i) => (
          <text key={`l${i}`} {...LABEL} size={fontSize.sm} color={t.c.foreground} absolute={{ left: 0, top: i * bandH + bandH / 2 - 9 }} w={labelW - 8} nowrap truncate inert>
            {String(row[xKey] ?? "")}
          </text>
        ))}
        {ticks.map((tick) => (
          <text key={`v${tick}`} {...LABEL} color={t.c.textWeak} absolute={{ left: xOf(tick) - 30, top: height - axisH + 4 }} w={60} textAlign="center" nowrap inert>
            {fmt(tick, format)}
          </text>
        ))}
        <surface absolute={{ left: 0, top: 0, right: 0, bottom: axisH }} touch="pan-y" onPointer={onPointer} />
        {at !== null && data[at] ? <Tip t={t} title={xText(data[at]![xKey])} rows={tipRows(data[at]!)} x={(() => { const end = xOf(stacked ? series.reduce((n, s) => n + num(data[at]![s]), 0) : Math.max(...series.map((s) => num(data[at]![s])), 0)); return [end, end] as [number, number]; })()} y={Math.max(0, at * bandH + bandH / 2 - (14 + series.length * 17) / 2)} width={width} /> : null}
      </col>,
    );
  }

  const height = height0;
  const left = 40;
  const bottom = 20;
  const plotW = Math.max(40, width - left - 4);
  const plotH = Math.max(40, height - bottom - 6);
  const numericX = type === "scatter" || data.every((row) => typeof row[xKey] === "number");
  const { ticks, min: yMin, max: yMax } = chartAxis(values, { fromZero: type === "bar" || type === "area" });
  const yOf = (v: number) => 6 + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;
  const xs = data.map((row) => num(row[xKey]));
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const band = plotW / Math.max(1, data.length);
  const xOf = (i: number) => (numericX && type !== "bar" ? left + ((xs[i]! - xMin) / (xMax - xMin || 1)) * plotW : left + band * i + band / 2);

  const paths: VPath[] = [];
  for (const tick of ticks) paths.push({ d: `M${left} ${yOf(tick)}H${left + plotW}`, stroke: t.c.border, strokeWidth: 1 });
  const at = scrub.at;
  if (at !== null && type === "bar") paths.push({ d: `M${left + band * at} 6h${band}V${6 + plotH}h${-band}Z`, fill: mix(t.c.foreground, 5, "transparent") });
  const base = new Array<number>(data.length).fill(0);
  const tops: number[][] = series.map(() => []);
  series.forEach((s, si) => {
    const color = colors[si % colors.length]!;
    if (type === "bar") {
      const groupW = band * 0.72;
      const w = stacked ? groupW : groupW / series.length;
      data.forEach((row, i) => {
        const v = num(row[s]);
        const x = left + band * i + (band - groupW) / 2 + (stacked ? 0 : w * si);
        const y0 = yOf(stacked ? base[i]! : 0);
        const y1 = yOf(stacked ? base[i]! + v : v);
        const top = Math.min(y0, y1);
        const h = Math.max(1, Math.abs(y1 - y0));
        const r = Math.min(3, w / 3, h / 2);
        paths.push({ d: `M${x} ${top + h}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + w - r}Q${x + w} ${top} ${x + w} ${top + r}V${top + h}Z`, fill: color });
        if (stacked) base[i]! += v;
      });
      return;
    }
    if (type === "scatter") {
      data.forEach((row, i) => {
        const y = yOf(num(row[s]));
        tops[si]![i] = y;
        paths.push({ d: circle(xOf(i), y, 3.5), fill: color, opacity: 0.85 });
      });
      return;
    }
    const pts = data.map((row, i) => {
      const v = num(row[s]) + (stacked ? base[i]! : 0);
      tops[si]![i] = yOf(v);
      return [xOf(i), yOf(v)] as const;
    });
    if (!pts.length) return;
    const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`).join("");
    if (type === "area") {
      const floor = stacked ? data.map((_, i) => [xOf(i), yOf(base[i]!)] as const).reverse() : [[pts[pts.length - 1]![0], yOf(Math.max(yMin, 0))] as const, [pts[0]![0], yOf(Math.max(yMin, 0))] as const];
      paths.push({ d: `${line}${floor.map(([x, y]) => `L${x} ${y}`).join("")}Z`, fill: color, opacity: stacked ? 0.85 : 0.18 });
      if (stacked) data.forEach((row, i) => (base[i]! += num(row[s])));
    }
    paths.push({ d: line, stroke: color, strokeWidth: 2, cap: "round" });
  });
  // The scrubbed point: a rule through it and a ringed dot on each series.
  if (at !== null && type !== "bar") {
    const x = xOf(at);
    paths.push({ d: `M${x} 6V${6 + plotH}`, stroke: mix(t.c.foreground, 35, "transparent"), strokeWidth: 1 });
    series.forEach((_, si) => {
      const y = tops[si]![at];
      if (y === undefined) return;
      paths.push({ d: circle(x, y, 5), fill: t.c.background });
      paths.push({ d: circle(x, y, 3.5), fill: colors[si % colors.length] });
    });
  }
  const drawX = data.map((_, i) => xOf(i));
  const onPointer = (e: SurfacePointer) =>
    scrub.handle(e, (ev) => (type === "bar" ? Math.max(0, Math.min(data.length - 1, Math.floor((ev.x - left) / band))) : nearestIndex(drawX, ev.x)));

  const labelEvery = Math.max(1, Math.ceil((data.length * 44) / plotW));
  return frame(
    160,
    <col w="full" h={height}>
      <vector w={width} h={height} viewBox={[width, height]} paths={paths} cache={still} inert />
      {ticks.map((tick) => (
        <text key={`y${tick}`} {...LABEL} color={t.c.textWeak} absolute={{ left: 0, top: yOf(tick) - 7 }} w={left - 6} textAlign="end" nowrap inert>
          {fmt(tick, format)}
        </text>
      ))}
      {data.map((row, i) =>
        i % labelEvery === 0 ? (
          <text key={`x${i}`} {...LABEL} color={t.c.textWeak} absolute={{ left: xOf(i) - 30, top: height - bottom + 4 }} w={60} textAlign="center" nowrap truncate inert>
            {xText(row[xKey])}
          </text>
        ) : null,
      )}
      <surface absolute={{ left: 0, top: 0, right: 0, bottom: bottom }} touch="pan-y" onPointer={onPointer} />
      {at !== null && data[at] ? <Tip t={t} title={xText(data[at]![xKey])} rows={tipRows(data[at]!)} x={type === "bar" ? [left + band * at, left + band * (at + 1)] : [xOf(at), xOf(at)]} y={4} width={width} /> : null}
    </col>,
  );
}

/** `<Sparkline>`: a trend with no axes, 80 × 24 unless sized. */
export function ViewSparkline({ p, paint }: { p: Record<string, unknown>; paint: Paint }) {
  const t = useTokens();
  const fixed = typeof p.width === "number" ? p.width : null;
  const [measured, setMeasured] = useState(80);
  const w = fixed ?? (p.width === undefined ? 80 : measured);
  const h = typeof p.height === "number" ? p.height : 24;
  const values = sparkValues(p);
  const color = paint(p.color) ?? t.c.interactive;
  const shapes = sparkShapes(values, w, h, p);
  const paths: VPath[] = [];
  if (p.type === "bar") for (const b of shapes.bars) paths.push({ d: `M${b.x} ${b.y}h${b.w}v${b.h}h${-b.w}Z`, fill: color, opacity: b.negative ? 0.45 : 1 });
  else {
    if (p.type === "area") paths.push({ d: shapes.area, fill: color, opacity: 0.16 });
    paths.push({ d: shapes.line, stroke: color, strokeWidth: 1.5, cap: "round" });
    if (shapes.last) paths.push({ d: circle(shapes.last.x, shapes.last.y, 2), fill: color });
  }
  const box = fixed !== null || p.width === undefined ? { w } : { w: (p.width === "full" || typeof p.width === "string" ? p.width : "full") as "full", onSize: (r: { w: number }) => setMeasured(Math.max(8, r.w)) };
  return (
    <col {...box} h={h} label={values.length ? `Trend from ${values[0]} to ${values[values.length - 1]}` : "Trend"}>
      <vector w={w} h={h} viewBox={[w, h]} paths={paths} />
    </col>
  );
}
