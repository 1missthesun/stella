import { TAU, type Point } from "@/ui/stella-character/geometry";
import { C, BLEED, SHAPES } from "@/ui/stella-character/shapes";
import {
  ACTIVITY_OF,
  BODY_R,
  INKS,
  SQ_CYCLE,
  SQ_FACE_GIVE,
  VIEW_SPAN,
  ambientTargets,
  eyeLayout,
  placeEyes,
  spawnParticles,
  squeezeBand,
  squeezeWarp,
  stepParticle,
  type Activity,
  type Particle,
  type StellaCharacterShape,
  type StellaCharacterState,
} from "@/ui/stella-character/rig-model";
import type { Loop } from "../../../host/rune-jsx/props";
import { VIEW, arcSvg, boundsOf, cellAt, defsSvg, eyesSvg, layoutSheet, lookSvg, particlesSvg, sheetSvg, singleSvg, type Ink, type Rect, type SheetLayout } from "./art";
import {
  AMBIENT_WINDOW_MS,
  EYE_INTRO_MS,
  MarkSim,
  PROGRESS_MS,
  RADAR_IMAGE_MS,
  SPARK_COUNT,
  SPARK_PERIOD,
  TIMING,
  TRANSITION_MS,
  TWINKLE_MS,
  eyeStepPoints,
  pulseAt,
  restPulseAt,
  sparkAt,
  standbyAt,
  swayAt,
  type EyeStep,
  type Look,
} from "./sim";
import { settle, steppedLoop, type Grain, type Pose } from "./tracks";

export type MarkConfig = {
  size: number;
  ink: "aurora" | "vivid";
  eye: string;
  glow: boolean;
  dpr: number;
};

/** What the engine draws, in points from the mark's top left. */
export type MarkNode =
  | { kind: "group"; key: string; loop: Loop | null; still: Pose; origin?: [number, number]; children: MarkNode[] }
  | { kind: "flip"; key: string; x: number; y: number; layout: SheetLayout; svg: string; loop: Loop | null; still: Pose }
  | { kind: "image"; key: string; x: number; y: number; w: number; h: number; svg: string }
  | { kind: "glow"; key: string; x: number; y: number; d: number; opacity: number; loop: Loop | null; still: Pose }
  | { kind: "spark"; key: string; x: number; y: number; d: number; color: string; loop: Loop | null; still: Pose }
  | { kind: "levels"; key: string; levels: { key: string; loop: Loop | null; still: Pose; child: MarkNode }[] }
  | { kind: "eyes"; scale: number };

/** The eyes drawn at `scale` about the mark's centre. */
export type EyeSource = (scale: number) => MarkNode | null;

export type MarkScene = { layers: MarkNode[]; eyes: EyeSource | null; burst: MarkNode | null };

/** `build` for each scale it is asked for, kept. */
export function perScale(build: (scale: number) => MarkNode | null): EyeSource {
  const made = new Map<number, MarkNode | null>();
  return (scale) => {
    if (!made.has(scale)) made.set(scale, build(scale));
    return made.get(scale)!;
  };
}

export const fpsFor = (size: number) => (size <= 48 ? 30 : 60);

/** Slow body motion a small mark shows as well in fewer steps; each period is a whole number of them. */
const SMALL_SLOW: ReadonlySet<Activity> = new Set(["twinkle", "squeeze", "radar", "progress"]);
const steadyFps = (size: number, a: Activity | null) => (size <= 48 && a && SMALL_SLOW.has(a) ? 20 : fpsFor(size));

type Ctx = Omit<MarkConfig, "ink"> & { u: number; stepMs: number; ink: Ink; inkName: "aurora" | "vivid"; defs: string; grain: Grain };

function ctxOf(cfg: MarkConfig): Ctx {
  const stops = INKS[cfg.ink] ?? INKS.aurora;
  const ink: Ink = { stops, eye: cfg.eye };
  const u = cfg.size / VIEW_SPAN;
  return { ...cfg, inkName: cfg.ink, u, stepMs: 1000 / fpsFor(cfg.size), ink, defs: defsSvg(ink), grain: { pt: 0.1, radius: cfg.size / 2, opacity: 1 / 128 } };
}

/** A point in viewBox units as points from the mark's top left. */
const at = (c: Ctx, x: number, y: number) => ({ x: (x + BLEED) * c.u, y: (y + BLEED) * c.u });
const box = (c: Ctx, r: Rect) => ({ ...at(c, r.x, r.y), w: r.w * c.u, h: r.h * c.u });

const steps = (c: Ctx, periodMs: number) => Math.max(1, Math.round(periodMs / c.stepMs));

/** Cells of one drawing per step, deduplicated, as a sheet flipped by an engine loop. */
function flip(c: Ctx, key: string, cells: string[], crop: Rect, repeat: boolean): MarkNode {
  const unique: string[] = [];
  const index = new Map<string, number>();
  const order = cells.map((cell) => {
    let i = index.get(cell);
    if (i === undefined) {
      i = unique.length;
      unique.push(cell);
      index.set(cell, i);
    }
    return i;
  });
  const place = box(c, crop);
  if (unique.length === 1) return { kind: "image", key, ...place, svg: singleSvg(unique[0]!, crop, c.defs) };
  const layout = layoutSheet(unique.length, place.w, place.h, c.dpr);
  const poses = order.map((i) => {
    const p = cellAt(layout, i);
    return { x: -p.x, y: -p.y };
  });
  return { kind: "flip", key, x: place.x, y: place.y, layout, svg: sheetSvg(unique, layout, crop, c.defs), loop: steppedLoop(poses, c.stepMs, { repeat }), still: poses[0]! };
}

function track(c: Ctx, values: Pose[], repeat = true, grain = c.grain) {
  const settled = settle(values, grain);
  return { loop: steppedLoop(settled, c.stepMs, { repeat }), still: settled[0] ?? {} };
}

/**
 * A repeating scale, `scales` per step, as copies of `child` drawn at whole half device pixels of
 * `radius` (points), one shown at a time by stepped opacity: the engine eases a scale it moves
 * into place over many frames, an opacity it shows at once.
 */
function scaleLevels(c: Ctx, key: string, scales: readonly number[], radius: number, child: (scale: number) => MarkNode): MarkNode {
  const grain = 0.5 / c.dpr / radius;
  const steps = scales.map((v) => Math.round(v / grain));
  const used = [...new Set(steps)].sort((a, b) => a - b);
  const levelOf = (q: number) => Math.round(q * grain * 1e5) / 1e5;
  if (used.length === 1) return child(levelOf(used[0]!));
  return {
    kind: "levels",
    key,
    levels: used.map((q) => {
      const opacity = steps.map((at) => ({ opacity: at === q ? 1 : 0 }));
      return { key: `${key}-${q}`, loop: steppedLoop(opacity, c.stepMs, { repeat: true }), still: opacity[0]!, child: child(levelOf(q)) };
    }),
  };
}

const sample = (sim: MarkSim, from: number, n: number, stepMs: number, opts?: { eyes?: boolean }) => {
  const out: Look[] = [];
  for (let k = 0; k < n; k++) out.push(sim.look(from + k * stepMs, opts));
  return out;
};

/** The whole mark at each step from `sim`'s current time, until it settles: one strip played once. */
export function transitionLayers(cfg: MarkConfig, sim: MarkSim, epoch: number): MarkNode[] {
  const c = ctxOf(cfg);
  const s = sim.clone();
  const n = steps(c, TRANSITION_MS) + 1;
  const cells = sample(s, sim.time, n, c.stepMs).map((look, k) => lookSvg(look, c.ink, String(k), undefined, c.glow));
  return [flip(c, `t${epoch}`, cells, VIEW, false)];
}

/** The mark at `sim`'s current time, still. */
export function stillLayers(cfg: MarkConfig, sim: MarkSim, epoch: number): MarkNode[] {
  const c = ctxOf(cfg);
  return [{ kind: "image", key: `p${epoch}`, ...box(c, VIEW), svg: singleSvg(lookSvg(sim.clone().look(sim.time), c.ink, "0", undefined, c.glow), VIEW, c.defs) }];
}

const bodyScale = (a: Activity | null) => (a ? BODY_R[a] : C) / C;

/** The eyes at `pts` with lids at `blink`, as the steady layers draw them: on the body, scaled with it. */
function eyeCell(c: Ctx, state: StellaCharacterState, shape: StellaCharacterShape, scale: number, pts: readonly Point[], blink: number): Point[][] {
  const sh = SHAPES[shape] ?? SHAPES.star;
  const out = [0, 1].map(() => Array.from({ length: pts.length }, (): Point => [0, 0]));
  placeEyes(eyeLayout(sh.face, state, 1, blink), pts, sh.ring, 0, 0, 0, null, out);
  for (const e of out) for (const p of e) {
    p[0] = C + (p[0] - C) * scale;
    p[1] = C + (p[1] - C) * scale;
  }
  return out;
}

const eyeCrop = (sets: Point[][][]) => boundsOf(sets.flat(), 3);

/** The eyes' loop for `state`, as the steady layers play it from its start. */
export function eyeLoop(cfg: MarkConfig, state: StellaCharacterState, shape: StellaCharacterShape, activity: Activity | null, loop: readonly EyeStep[], eyeScale: number): MarkNode | null {
  if (activity === "dots") return null;
  const c = ctxOf(cfg);
  const scale = bodyScale(activity) * eyeScale;
  const sets = loop.map((s) => eyeCell(c, state, shape, scale, eyeStepPoints(s), s.blink));
  const crop = eyeCrop(sets);
  return flip(c, `e-${state}-${shape}-${activity}-${eyeScale}`, sets.map((e) => eyesSvg(e, c.ink.eye)), crop, true);
}

/** The eyes settling from where `sim` has them now onto its state's first pose, played once. */
export function eyeIntro(cfg: MarkConfig, sim: MarkSim, epoch: number, eyeScale: number): MarkNode | null {
  if (sim.activity === "dots") return null;
  const c = ctxOf(cfg);
  const s = sim.clone();
  const scale = bodyScale(sim.activity) * eyeScale;
  const sets: Point[][][] = [];
  for (let k = 0; k <= steps(c, EYE_INTRO_MS); k++) {
    const t = sim.time + k * c.stepMs;
    s.advance(t);
    const eye = s.eyeAt(t);
    sets.push(eyeCell(c, s.state, s.shapeName, scale, eye.pts, eye.blink));
  }
  return flip(c, `ei${epoch}-${eyeScale}`, sets.map((e) => eyesSvg(e, c.ink.eye)), eyeCrop(sets), false);
}

/** Sparkles flying out of the mark from now, played once. */
export function burstLayer(cfg: MarkConfig, count: number, epoch: number): { node: MarkNode; ms: number } {
  const c = ctxOf(cfg);
  const stepMs = 1000 / 30;
  let live: Particle[] = spawnParticles(count, (a, b) => a + Math.random() * (b - a));
  const cells: string[] = [];
  while (live.length && cells.length < 60) {
    cells.push(particlesSvg(live));
    live = live.filter((p) => stepParticle(p, stepMs / 1000));
  }
  cells.push("");
  const node = flip({ ...c, stepMs }, `b${epoch}`, cells, VIEW, false);
  return { node, ms: cells.length * stepMs };
}

/** The ink's colour at `offset` along its gradient. */
function inkAt(stops: Ink["stops"], offset: number): string {
  const hex = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  for (let i = 1; i < stops.length; i++) {
    const [ca, oa] = stops[i - 1]!;
    const [cb, ob] = stops[i]!;
    if (offset <= ob || i === stops.length - 1) {
      const k = Math.min(1, Math.max(0, (offset - oa) / (ob - oa || 1)));
      const a = hex(ca),
        b = hex(cb);
      return "#" + a.map((v, j) => Math.round(v + (b[j]! - v) * k).toString(16).padStart(2, "0")).join("");
    }
  }
  return stops[0]![0];
}
const inkOffsetAt = (y: number) => (C * 1.86 - y) / (C * 1.72);

const STEADY = new Map<string, MarkScene["layers"]>();

/**
 * The layers that loop once `state` has settled, `activityClock` and `ambientClock` (ms) into its
 * activity's and the idle drift's loops: static drawings and short sheets, moved by engine loops.
 */
export function steadyLayers(cfg: MarkConfig, state: StellaCharacterState, shape: StellaCharacterShape, activityClock: number, ambientClock: number): MarkScene["layers"] {
  const key = JSON.stringify([cfg, state, shape, Math.round(activityClock), Math.round(ambientClock)]);
  const hit = STEADY.get(key);
  if (hit) return hit;
  const layers = buildSteady(ctxOf(cfg), state, shape, activityClock, ambientClock);
  STEADY.set(key, layers);
  if (STEADY.size > 12) STEADY.delete(STEADY.keys().next().value!);
  return layers;
}

function buildSteady(base: Ctx, state: StellaCharacterState, shape: StellaCharacterShape, activityClock: number, ambientClock: number): MarkScene["layers"] {
  const c = { ...base, stepMs: 1000 / steadyFps(base.size, ACTIVITY_OF[state] ?? null) };
  const sim = new MarkSim(state, shape, c.size, c.stepMs, 0);
  sim.activityStart = -activityClock;
  sim.ambientStart = -ambientClock;
  const a = sim.activity;
  sim.bounceStart = a === "dots" ? -activityClock : null;
  const id = `${state}-${shape}-${Math.round(activityClock)}-${Math.round(ambientClock)}`;
  const looks = (periodMs: number) => sample(sim.clone(), 0, steps(c, periodMs), c.stepMs, { eyes: false });
  const clocks = (periodMs: number, from: number) => Array.from({ length: steps(c, periodMs) }, (_, k) => from + k * c.stepMs);
  const centre = at(c, C, C);
  const layers: MarkNode[] = [];

  if (a === "dots") {
    const cells = looks(TIMING.dots.period).map((l, k) => lookSvg(l, c.ink, String(k), { glow: true, dots: true, body: true }, c.glow));
    return [flip(c, `d-${id}`, cells, VIEW, true)];
  }

  const s = bodyScale(a);
  const first = sim.clone().look(0, { eyes: false });

  if (c.glow) {
    const d = C * 2.04 * c.u;
    const opacity = a === "twinkle" ? 1 : 0.55;
    const times = a ? clocks(TIMING[a].pulse, activityClock) : clocks(AMBIENT_WINDOW_MS, ambientClock);
    const scales = times.map((t) => (a ? s * pulseAt(t, TIMING[a].pulse) : ambientTargets(t).breathe * restPulseAt(t)));
    const glowAt = (k: number): MarkNode => ({ kind: "glow", key: `g-${id}-${k}`, x: centre.x - (d * k) / 2, y: centre.y - (d * k) / 2, d: d * k, opacity, loop: null, still: {} });
    const glow = scaleLevels(c, `gl-${id}`, scales, d / 2, glowAt);
    if (a) layers.push(glow);
    else {
      const bob = times.map((t) => {
        const amb = ambientTargets(t);
        return { x: amb.bobX * c.u, y: amb.bobY * c.u };
      });
      layers.push({ kind: "group", key: `gw-${id}`, ...track(c, bob), children: [glow] });
    }
  }

  if (a === "orbit") {
    const d = 34 * c.u;
    const back = inkAt(c.ink.stops, inkOffsetAt(C * 1.42));
    const front = inkAt(c.ink.stops, inkOffsetAt(C * 0.58));
    const grain = { ...c.grain, radius: d / 2 };
    const times = clocks(SPARK_PERIOD, activityClock);
    for (let i = 0; i < SPARK_COUNT; i++) {
      const pose = (t: number, mix: (y: number) => number): Pose => {
        const sp = sparkAt(i, t, 1);
        return { x: (sp.x - C) * c.u, y: (sp.y - C) * c.u, scale: sp.scale / 17, rotate: sp.rotate, opacity: sp.opacity * mix(sp.y) };
      };
      const place = { x: centre.x - d / 2, y: centre.y - d / 2, d };
      layers.push({ kind: "spark", key: `s${i}-${id}`, ...place, color: back, ...track(c, times.map((t) => pose(t, () => 1)), true, grain) });
      layers.push({ kind: "spark", key: `S${i}-${id}`, ...place, color: front, ...track(c, times.map((t) => pose(t, (y) => Math.min(1, Math.max(0, (C * 1.42 - y) / (C * 0.84))))), true, grain) });
    }
  }
  if (a === "radar") {
    const cells = looks(RADAR_IMAGE_MS).map((l, k) => lookSvg(l, c.ink, String(k), { decor: true }));
    layers.push(flip(c, `r-${id}`, cells, VIEW, true));
  }
  if (a === "progress") {
    const color = c.ink.stops[2]?.[0] ?? "#4878db";
    const arc = first.arc!;
    const values = clocks(PROGRESS_MS, activityClock).map((t) => ({ rotate: ((t % PROGRESS_MS) / PROGRESS_MS) * TAU }));
    layers.push({
      kind: "group",
      key: `a-${id}`,
      origin: [0.5, 0.5],
      ...track(c, values, true, { ...c.grain, radius: arc.r * c.u }),
      children: [{ kind: "image", key: `ai-${id}`, ...box(c, VIEW), svg: singleSvg(arcSvg({ ...arc, dashOffset: 0 }, color), VIEW, c.defs) }],
    });
  }

  let body: MarkNode;
  if (a === "twinkle" || a === "squeeze") {
    const cells = looks(a === "twinkle" ? TWINKLE_MS : SQ_CYCLE).map((l, k) => lookSvg(l, c.ink, String(k), { body: true }));
    body = flip(c, `b-${id}`, cells, VIEW, true);
  } else {
    const bodyAt = (k: number): MarkNode => {
      const still: Look = { ...first, body: { tx: C, ty: C, rot: 0, sx: s * k, sy: s * k, alpha: 1 }, sweep: null };
      return { kind: "image", key: `b-${id}-${k}`, ...box(c, VIEW), svg: singleSvg(lookSvg(still, c.ink, "0", { body: true }), VIEW, c.defs) };
    };
    body = a ? bodyAt(1) : scaleLevels(c, `bl-${id}`, clocks(AMBIENT_WINDOW_MS, ambientClock).map((t) => ambientTargets(t).breathe), (c.size / 2) * s, bodyAt);
  }

  let eyes: MarkNode = { kind: "eyes", scale: 1 };
  if (a === "squeeze") {
    const sh = SHAPES[shape] ?? SHAPES.star;
    const lay = eyeLayout(sh.face, state, 1, 1);
    const l0: Point = [lay.socketX - lay.half, lay.socketY];
    const r0: Point = [lay.socketX + lay.half, lay.socketY];
    const values = looks(SQ_CYCLE).map((l, k) => {
      const warp = squeezeWarp(squeezeBand(activityClock + k * c.stepMs, 0), 1, SQ_FACE_GIVE);
      const b = l.body;
      const place = ([px, py]: Point): Point => {
        const [wx, wy] = warp(px, py);
        return [b.tx + (wx - C) * b.sx, b.ty + (wy - C) * b.sy];
      };
      const l1 = place(l0),
        r1 = place(r0);
      const scale = (r1[0] - l1[0]) / (r0[0] - l0[0]);
      const mx0 = (l0[0] + r0[0]) / 2,
        my0 = l0[1];
      const mx1 = (l1[0] + r1[0]) / 2,
        my1 = (l1[1] + r1[1]) / 2;
      return { x: (mx1 - C - scale * (mx0 - C)) * c.u, y: (my1 - C - scale * (my0 - C)) * c.u, scale };
    });
    const reach = Math.max(Math.abs(l0[0] - C), Math.abs(r0[0] - C)) * c.u * s;
    const levels = scaleLevels(c, `el-${id}`, values.map((v) => v.scale), reach, (k) => ({ kind: "eyes", scale: k }));
    eyes = { kind: "group", key: `ew-${id}`, ...track(c, values.map((v) => ({ x: v.x, y: v.y }))), children: [levels] };
  }

  const inner: MarkNode[] = [body, eyes];
  if (!a) {
    const values = clocks(AMBIENT_WINDOW_MS, ambientClock).map((t) => {
      const amb = ambientTargets(t);
      return { x: amb.bobX * c.u, y: amb.bobY * c.u };
    });
    layers.push({ kind: "group", key: `w-${id}`, ...track(c, values), children: inner });
  } else if (a === "orbit" || a === "progress") {
    const period = TIMING[a].sway;
    const values = clocks(period, activityClock).map((t) => ({ rotate: (swayAt(t, period) * Math.PI) / 180 }));
    layers.push({ kind: "group", key: `w-${id}`, origin: [0.5, 0.5], ...track(c, values), children: inner });
  } else if (a === "standby") {
    const values = clocks(SPARK_PERIOD, activityClock).map((t) => ({ opacity: standbyAt(t, 1) }));
    layers.push({ kind: "group", key: `w-${id}`, ...track(c, values), children: inner });
  } else layers.push(...inner);
  return layers;
}

const eyeCentre = (eyes: readonly (readonly Point[])[]): [number, number] => {
  let x = 0,
    y = 0,
    n = 0;
  for (const e of eyes)
    for (const p of e) {
      x += p[0];
      y += p[1];
      n++;
    }
  return [x / n, y / n];
};

