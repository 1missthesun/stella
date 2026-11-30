// A view's `<Chart>` on the phone: line, area, bar (upright or horizontal), pie and scatter as SVG.
// A finger dragged across the plot (or a tap on it) shows the exact values at that point. Also the
// axis-free `<Sparkline>`.
import { useMemo, useRef, useState } from "react";
import { chartAxis, chartKind, nearestIndex, sparkShapes, sparkValues } from "@stella/views/chart";
import { estimateTextWidth, formatAxis, formatValue } from "@stella/views/format";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Svg, { Path, Text as SvgText } from "react-native-svg";
import { Text } from "../components/Text";
import { selectionTick } from "../lib/haptics";
import type { Colors } from "../theme/colors";
import { fonts } from "../theme/fonts";
import { mix, sizeOf, type Paint } from "./view-style";

type Shape = { d: string; fill?: string; stroke?: string; strokeWidth?: number; opacity?: number };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

/**
 * Which row a finger is over. Sideways drags scrub an upright chart (an up-and-down drag stays the
 * page's scroll); a horizontal bar chart scrubs after a short hold, since its rows run down the page.
 * A tap shows that row, and a tap on it again hides it.
 */
function useScrub(rowAt: (x: number, y: number) => number, vertical: boolean) {
  const [at, setAt] = useState<number | null>(null);
  const latest = useRef({ rowAt, at });
  latest.current = { rowAt, at };
  const gesture = useMemo(() => {
    const show = (x: number, y: number) => {
      const i = latest.current.rowAt(x, y);
      if (i !== latest.current.at) selectionTick();
      latest.current.at = i;
      setAt(i);
    };
    const pan = (vertical ? Gesture.Pan().activateAfterLongPress(180) : Gesture.Pan().activeOffsetX([-6, 6]).failOffsetY([-10, 10]))
      .runOnJS(true)
      .onStart((e) => show(e.x, e.y))
      .onUpdate((e) => show(e.x, e.y))
      .onFinalize(() => setAt(null));
    const tap = Gesture.Tap()
      .runOnJS(true)
      .onEnd((e) => {
        const i = latest.current.rowAt(e.x, e.y);
        setAt(i === latest.current.at ? null : i);
      });
    return Gesture.Exclusive(pan, tap);
  }, [vertical]);
  return { at, gesture };
}

/** The value card: the row's label, then each series' value. Right of `x[1]`, or left of `x[0]` when the right has no room. */
function Tip({ colors, title, rows, x, y, width }: { colors: Colors; title: string; rows: { color: string; name: string; value: string }[]; x: [number, number]; y: number; width: number }) {
  const left = width - x[1] < 140 && x[0] > 140;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: y,
        ...(left ? { right: Math.max(0, width - x[0] + 10) } : { left: Math.min(Math.max(0, x[1] + 10), Math.max(0, width - 140)) }),
        maxWidth: 200,
        paddingHorizontal: 9,
        paddingVertical: 7,
        gap: 3,
        borderRadius: 10,
        backgroundColor: colors.card,
        borderWidth: 1,
        borderColor: colors.border,
        boxShadow: "0px 4px 14px rgba(0,0,0,0.18)",
      }}
    >
      <Text style={{ fontFamily: fonts.sans.semiBold, fontSize: 12, color: colors.text }} numberOfLines={1}>
        {title}
      </Text>
      {rows.map((r) => (
        <View key={r.name} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: r.color }} />
          {rows.length > 1 ? <Text style={{ fontFamily: fonts.sans.regular, fontSize: 12, color: colors.textMuted }}>{r.name}</Text> : null}
          <Text style={{ fontFamily: fonts.sans.medium, fontSize: 12, color: colors.text, fontVariant: ["tabular-nums"] }}>{r.value}</Text>
        </View>
      ))}
    </View>
  );
}

export function ViewChart({ p, colors, paint }: { p: Record<string, unknown>; colors: Colors; paint: Paint }) {
  const [width, setWidth] = useState(340);
  const { type, horizontal } = chartKind(p);
  const data = (Array.isArray(p.data) ? p.data : []) as Record<string, unknown>[];
  const xKey = String(p.x ?? "x");
  const series = (Array.isArray(p.y) ? p.y : [p.y]).filter((s): s is string => typeof s === "string");
  const height0 = typeof p.height === "number" ? p.height : 200;
  const base5 = [colors.accent, colors.ok, colors.warning, colors.danger, "#bf5af2"];
  const palette = Array.isArray(p.colors) && p.colors.length ? (p.colors as string[]).map((c) => paint(c) ?? c) : [...base5, ...base5.map((c) => mix(c, 55, colors.background))];
  const format = typeof p.format === "string" ? p.format : undefined;
  const fmt = (v: number, f?: string) => formatAxis(v, f, { currency: p.currency });
  const exact = (v: number) => (format ? formatValue(v, format, { currency: p.currency }) : formatValue(v, "number"));
  const xText = (v: unknown) => (typeof v === "number" ? fmt(v) : String(v ?? ""));
  const legend = (p.legend ?? series.length > 1) && type !== "pie";
  const title = typeof p.title === "string" ? p.title : null;
  const label = { fontFamily: fonts.sans.regular, fontSize: 12, color: colors.textMuted } as const;
  const tipRows = (row: Record<string, unknown>) => series.map((s, i) => ({ color: palette[i % palette.length]!, name: s, value: exact(num(row[s])) }));

  // Geometry for the scrub, filled in below for the chart drawn.
  const geo = useRef<{ rowAt: (x: number, y: number) => number }>({ rowAt: () => 0 });
  const scrub = useScrub((x, y) => geo.current.rowAt(x, y), horizontal);

  const header = (
    <>
      {title ? <Text style={{ fontFamily: fonts.sans.semiBold, fontSize: 16, color: colors.text }}>{title}</Text> : null}
      {legend ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          {series.map((s, i) => (
            <View key={s} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: palette[i % palette.length] }} />
              <Text style={label}>{s}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
  const onLayout = (w: number) => setWidth(Math.max(type === "pie" ? 120 : 160, Math.floor(w)));
  const frame = (children: React.ReactNode) => (
    <View style={{ alignSelf: "stretch", gap: 8 }} onLayout={(e) => onLayout(e.nativeEvent.layout.width)}>
      {header}
      {children}
    </View>
  );
  const paths = (shapes: Shape[]) =>
    shapes.map((shape, i) => <Path key={i} d={shape.d} fill={shape.fill ?? "none"} stroke={shape.stroke} strokeWidth={shape.strokeWidth} strokeLinecap="round" strokeLinejoin="round" opacity={shape.opacity} />);

  // No data: the plot's floor alone, with no axis to read (ticks of nothing would be made up).
  const empty = data.length === 0 || series.length === 0 || (type === "pie" && data.every((row) => !(num(row[series[0]!]) > 0)));
  if (empty) {
    return frame(
      <Svg width={width} height={height0}>
        <Path d={`M0 ${height0 - 1}H${width}`} stroke={colors.border} strokeWidth={1} />
      </Svg>,
    );
  }

  if (type === "pie") {
    const key = series[0] ?? "value";
    const total = data.reduce((sum, row) => sum + Math.max(0, num(row[key])), 0) || 1;
    const r = Math.min(height0, width * 0.45) / 2 - 4;
    const cx = r + 4;
    const cy = r + 4;
    let angle = -Math.PI / 2;
    const slices = data.map((row, i) => {
      const share = Math.max(0, num(row[key])) / total;
      const a0 = angle;
      const a1 = angle + share * Math.PI * 2;
      angle = a1;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const d =
        share >= 0.9999
          ? `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
          : `M${cx} ${cy}L${cx + r * Math.cos(a0)} ${cy + r * Math.sin(a0)}A${r} ${r} 0 ${large} 1 ${cx + r * Math.cos(a1 - 1e-6)} ${cy + r * Math.sin(a1 - 1e-6)}Z`;
      return <Path key={i} d={d} fill={palette[i % palette.length]} stroke={colors.background} strokeWidth={1.5} />;
    });
    return frame(
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        <Svg width={cx * 2} height={cy * 2}>
          {slices}
        </Svg>
        <View style={{ flex: 1, gap: 6 }}>
          {data.map((row, i) => (
            <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: palette[i % palette.length] }} />
              <Text style={[label, { fontSize: 13, color: colors.text, flex: 1 }]} numberOfLines={1}>
                {String(row[xKey] ?? "")}
              </Text>
              <Text style={[label, { fontSize: 13, fontVariant: ["tabular-nums"] }]}>{`${Math.round((Math.max(0, num(row[key])) / total) * 100)}%`}</Text>
            </View>
          ))}
        </View>
      </View>,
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
  const at = scrub.at !== null && scrub.at < data.length ? scrub.at : null;
  const hover = mix(colors.text, 6, "transparent");

  if (horizontal) {
    // One band per row, top to bottom; labels in a column on the left, bars growing right.
    const band = Math.max(28, (stacked ? 1 : series.length) * 12 + 16);
    const axisH = 20;
    const height = typeof p.height === "number" ? p.height : data.length * band + axisH;
    const bandH = (height - axisH) / Math.max(1, data.length);
    const longest = data.reduce((n, row) => Math.max(n, estimateTextWidth(String(row[xKey] ?? ""), 13)), 0);
    const labelW = Math.min(Math.round(width * 0.38), Math.max(28, Math.ceil(longest) + 12));
    const plotW = Math.max(40, width - labelW - 8);
    const { ticks, min: vMin, max: vMax } = chartAxis(values, { fromZero: true });
    const xOf = (v: number) => labelW + ((v - vMin) / (vMax - vMin || 1)) * plotW;
    const shapes: Shape[] = [];
    for (const tick of ticks) shapes.push({ d: `M${xOf(tick)} 0V${height - axisH}`, stroke: colors.border, strokeWidth: 1 });
    if (at !== null) shapes.push({ d: `M0 ${at * bandH}h${width}v${bandH}h${-width}Z`, fill: hover });
    const base = new Array<number>(data.length).fill(0);
    series.forEach((s, si) => {
      const color = palette[si % palette.length]!;
      const groupH = bandH * 0.68;
      const bh = stacked ? groupH : groupH / series.length;
      data.forEach((row, i) => {
        const v = num(row[s]);
        const y = i * bandH + (bandH - groupH) / 2 + (stacked ? 0 : bh * si);
        const x0 = xOf(stacked ? base[i]! : 0);
        const x1 = xOf(stacked ? base[i]! + v : v);
        const l = Math.min(x0, x1);
        const w = Math.max(1, Math.abs(x1 - x0));
        const r = Math.min(3, bh / 3, w / 2);
        shapes.push({ d: `M${l} ${y}H${l + w - r}Q${l + w} ${y} ${l + w} ${y + r}V${y + bh - r}Q${l + w} ${y + bh} ${l + w - r} ${y + bh}H${l}Z`, fill: color });
        if (stacked) base[i]! += v;
      });
    });
    geo.current.rowAt = (_x, y) => Math.max(0, Math.min(data.length - 1, Math.floor(y / bandH)));
    const end = at !== null ? xOf(stacked ? series.reduce((n, s) => n + num(data[at]![s]), 0) : Math.max(...series.map((s) => num(data[at]![s])), 0)) : 0;
    return frame(
      <GestureDetector gesture={scrub.gesture}>
        <View style={{ width, height }} accessibilityRole="image" accessibilityLabel={title ?? undefined}>
          <Svg width={width} height={height}>
            {paths(shapes)}
            {data.map((row, i) => (
              <SvgText key={`l${i}`} x={0} y={i * bandH + bandH / 2 + 4.5} fontSize={13} fontFamily={fonts.sans.regular} fill={colors.text}>
                {String(row[xKey] ?? "").slice(0, 24)}
              </SvgText>
            ))}
            {ticks.map((tick) => (
              <SvgText key={`v${tick}`} x={xOf(tick)} y={height - 5} fontSize={11} fontFamily={fonts.sans.regular} fill={colors.textMuted} textAnchor="middle">
                {fmt(tick, format)}
              </SvgText>
            ))}
          </Svg>
          {at !== null ? <Tip colors={colors} title={xText(data[at]![xKey])} rows={tipRows(data[at]!)} x={[end, end]} y={Math.max(0, at * bandH + bandH / 2 - (16 + series.length * 17) / 2)} width={width} /> : null}
        </View>
      </GestureDetector>,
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

  const shapes: Shape[] = [];
  for (const tick of ticks) shapes.push({ d: `M${left} ${yOf(tick)}H${left + plotW}`, stroke: colors.border, strokeWidth: 1 });
  if (at !== null && type === "bar") shapes.push({ d: `M${left + band * at} 6h${band}V${6 + plotH}h${-band}Z`, fill: hover });
  const base = new Array<number>(data.length).fill(0);
  const tops: number[][] = series.map(() => []);
  series.forEach((s, si) => {
    const color = palette[si % palette.length]!;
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
        shapes.push({ d: `M${x} ${top + h}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + w - r}Q${x + w} ${top} ${x + w} ${top + r}V${top + h}Z`, fill: color });
        if (stacked) base[i]! += v;
      });
      return;
    }
    if (type === "scatter") {
      data.forEach((row, i) => {
        const y = yOf(num(row[s]));
        tops[si]![i] = y;
        shapes.push({ d: circle(xOf(i), y, 3.5), fill: color, opacity: 0.85 });
      });
      return;
    }
    const pts = data.map((row, i) => {
      const y = yOf(num(row[s]) + (stacked ? base[i]! : 0));
      tops[si]![i] = y;
      return [xOf(i), y] as const;
    });
    if (!pts.length) return;
    const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`).join("");
    if (type === "area") {
      const floor = stacked
        ? data.map((_, i) => [xOf(i), yOf(base[i]!)] as const).reverse()
        : [[pts[pts.length - 1]![0], yOf(Math.max(yMin, 0))] as const, [pts[0]![0], yOf(Math.max(yMin, 0))] as const];
      shapes.push({ d: `${line}${floor.map(([x, y]) => `L${x} ${y}`).join("")}Z`, fill: color, opacity: stacked ? 0.85 : 0.18 });
      if (stacked) data.forEach((row, i) => (base[i]! += num(row[s])));
    }
    shapes.push({ d: line, stroke: color, strokeWidth: 2 });
  });
  // The scrubbed point: a rule through it and a ringed dot on each series.
  if (at !== null && type !== "bar") {
    const x = xOf(at);
    shapes.push({ d: `M${x} 6V${6 + plotH}`, stroke: mix(colors.text, 35, "transparent"), strokeWidth: 1 });
    series.forEach((_, si) => {
      const y = tops[si]![at];
      if (y === undefined) return;
      shapes.push({ d: circle(x, y, 5), fill: colors.background });
      shapes.push({ d: circle(x, y, 3.5), fill: palette[si % palette.length] });
    });
  }
  const drawX = data.map((_, i) => xOf(i));
  geo.current.rowAt = (x) => (type === "bar" ? Math.max(0, Math.min(data.length - 1, Math.floor((x - left) / band))) : nearestIndex(drawX, x));

  const labelEvery = Math.max(1, Math.ceil((data.length * 44) / plotW));
  return frame(
    <GestureDetector gesture={scrub.gesture}>
      <View style={{ width, height }} accessibilityRole="image" accessibilityLabel={title ?? undefined}>
        <Svg width={width} height={height}>
          {paths(shapes)}
          {ticks.map((tick) => (
            <SvgText key={`y${tick}`} x={left - 6} y={yOf(tick) + 4} fontSize={11} fontFamily={fonts.sans.regular} fill={colors.textMuted} textAnchor="end">
              {fmt(tick, format)}
            </SvgText>
          ))}
          {data.map((row, i) =>
            i % labelEvery === 0 ? (
              <SvgText key={`x${i}`} x={xOf(i)} y={height - 5} fontSize={11} fontFamily={fonts.sans.regular} fill={colors.textMuted} textAnchor="middle">
                {xText(row[xKey]).slice(0, 10)}
              </SvgText>
            ) : null,
          )}
        </Svg>
        {at !== null ? <Tip colors={colors} title={xText(data[at]![xKey])} rows={tipRows(data[at]!)} x={type === "bar" ? [left + band * at, left + band * (at + 1)] : [xOf(at), xOf(at)]} y={4} width={width} /> : null}
      </View>
    </GestureDetector>,
  );
}

/** `<Sparkline>`: a trend with no axes, 80 × 24 unless sized. */
export function ViewSparkline({ p, colors, paint }: { p: Record<string, unknown>; colors: Colors; paint: Paint }) {
  const fixed = typeof p.width === "number" ? p.width : null;
  const fill = fixed === null && p.width !== undefined;
  const [measured, setMeasured] = useState(80);
  const w = fixed ?? (fill ? measured : 80);
  const h = typeof p.height === "number" ? p.height : 24;
  const values = sparkValues(p);
  const color = paint(p.color) ?? colors.accent;
  const shapes = sparkShapes(values, w, h, p);
  const out: Shape[] = [];
  if (p.type === "bar") for (const b of shapes.bars) out.push({ d: `M${b.x} ${b.y}h${b.w}v${b.h}h${-b.w}Z`, fill: color, opacity: b.negative ? 0.45 : 1 });
  else {
    if (p.type === "area") out.push({ d: shapes.area, fill: color, opacity: 0.16 });
    out.push({ d: shapes.line, stroke: color, strokeWidth: 1.5 });
    if (shapes.last) out.push({ d: circle(shapes.last.x, shapes.last.y, 2), fill: color });
  }
  const size = sizeOf(p.width);
  return (
    <View
      style={fill ? { width: size ?? "100%", height: h } : { width: w, height: h }}
      onLayout={fill ? (e) => setMeasured(Math.max(8, Math.floor(e.nativeEvent.layout.width))) : undefined}
      accessibilityRole="image"
      accessibilityLabel={values.length ? `Trend from ${values[0]} to ${values[values.length - 1]}` : "Trend"}
    >
      <Svg width={w} height={h}>
        {out.map((s, i) => (
          <Path key={i} d={s.d} fill={s.fill ?? "none"} stroke={s.stroke} strokeWidth={s.strokeWidth} strokeLinecap="round" strokeLinejoin="round" opacity={s.opacity} />
        ))}
      </Svg>
    </View>
  );
}
