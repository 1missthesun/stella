import type { Point } from "@/ui/stella-character/geometry";
import { C, BLEED, SHAPES } from "@/ui/stella-character/shapes";
import {
  ACTIVITY_OF,
  BODY_R,
  INKS,
  SCAN_MS,
  SQ_CYCLE,
  TURN_MS,
  SQ_FACE_GIVE,
  VIEW_SPAN,
  ambientTargets,
  eyeLayout,
  placeEyes,
  scanAt,
  spawnParticles,
  squeezeBand,
  squeezeWarp,
  stepParticle,
  turnAt,
  type Activity,
  type Particle,
  type StellaCharacterShape,
  type StellaCharacterState,
} from "@/ui/stella-character/rig-model";
import type { Loop } from "../../../host/rune-jsx/props";
import {
  VIEW,
  boundsOf,
  cellAt,
  defsSvg,
  eyesSvg,
  glowCircleSvg,
  layoutSheet,
  lookSvg,
  particlesSvg,
  progressArcIconBody,
  rigidBodySvg,
  sheetSvg,
  singleSvg,
  turnBodySvg,
  type Ink,
  type Rect,
  type SheetLayout,
} from "./art";
import {
  AMBIENT_WINDOW_MS,
  EYE_INTRO_MS,
  MarkSim,
  PROGRESS_MS,
  RADAR_IMAGE_MS,
  STANDBY_BREATH_MS,
  TIMING,
  TRANSITION_MS,
  TWINKLE_MS,
  eyeSchedule,
  eyeStepPoints,
  pulseAt,
  restPulseAt,
  standbyAt,
  swayAt,
  type Look,
} from "./sim";
import { steppedLoop, type Pose } from "./tracks";

export type MarkConfig = {
  size: number;
  ink: "aurora" | "vivid";
  eye: string;
  glow: boolean;
  dpr: number;
};

/** How the steady activity moves the eyes inside their single `FlipSlot`. */
export type EyeMotion =
  | { kind: "none" }
  | { kind: "turn"; clock: number }
  | { kind: "scan"; clock: number }
  | { kind: "squeeze"; clock: number }
  | { kind: "progress"; clock: number }
  | { kind: "idle"; clock: number };

/** A drawing or a sheet of them (`flip`). */
type Drawing = Extract<MarkNode, { kind: "flip" | "image" }>;

/**
 * What the engine draws, in points from the mark's top left.
 * Every animated node is either a `flip` (`FlipSlot`) or `spinIcon` (`RotationSlot`), so every
 * steady and transitional frame takes Rune's `loop_step()` fast path (zero paint walk, single pass).
 */
export type MarkNode =
  | { kind: "flip"; key: string; x: number; y: number; layout: SheetLayout; svg: string; loop: Loop | null; still: Pose }
  | { kind: "image"; key: string; x: number; y: number; w: number; h: number; svg: string }
  | { kind: "spinIcon"; key: string; name: string; svg: string; view: number; size: number; color: string; opacity: number; period: number }
  | { kind: "eyes"; motion: EyeMotion };

/** The eyes drawn for a given activity motion. */
export type EyeSource = (motion: EyeMotion) => MarkNode | null;

export type MarkScene = { layers: MarkNode[]; eyes: EyeSource | null; burst: MarkNode | null };

/** Caches `build` by motion key. */
export function perMotion(build: (motion: EyeMotion) => MarkNode | null): EyeSource {
  const made = new Map<string, MarkNode | null>();
  return (motion) => {
    const k = motion.kind === "none" ? "none" : `${motion.kind}:${Math.round(motion.clock)}`;
    if (!made.has(k)) made.set(k, build(motion));
    return made.get(k)!;
  };
}

/** Target animation cadence: native 120 FPS whenever the sheet fits comfortably inside the raster cache. */
const FPS_TIERS = [120, 60, 40, 30] as const;

/**
 * Picks the highest clean divisor of 120 Hz whose unique frames fit inside `maxSidePx × maxSidePx`
 * at the engine's 2× vector raster scale. Sizes up to 64 pt get full 120 FPS across every state.
 */
function sheetFps(size: number, uniqueSpanMs: number, maxSidePx = 2400): number {
  const cellPx = (size + 2) * 2;
  const perSide = Math.max(1, Math.floor(maxSidePx / cellPx));
  const maxCells = perSide * perSide;
  for (const fps of FPS_TIERS) {
    if (Math.ceil((uniqueSpanMs * fps) / 1000) + 1 <= maxCells) return fps;
  }
  return 30;
}

export const fpsFor = (size: number) => sheetFps(size, TRANSITION_MS);

/** Unique active span (ms) of each activity's body sheet (accounting for holds and symmetry). */
function activeSpanMs(a: Activity): number {
  switch (a) {
    case "turn":
      return TURN_MS * 0.62;
    case "scan":
      return SCAN_MS * 0.26; // return hop mirrors outbound hop
    case "radar":
      return RADAR_IMAGE_MS;
    case "dots":
      return TIMING.dots.period;
    case "twinkle":
      return TWINKLE_MS;
    case "squeeze":
      return SQ_CYCLE;
    case "progress":
    case "standby":
      return 0;
  }
}

const steadyFps = (size: number, a: Activity | null) => (a ? sheetFps(size, activeSpanMs(a)) : 30);

type Ctx = Omit<MarkConfig, "ink"> & { u: number; stepMs: number; ink: Ink; inkName: "aurora" | "vivid"; defs: string; baseDefs: (shape: StellaCharacterShape) => string };

function ctxOf(cfg: MarkConfig, fps = fpsFor(cfg.size)): Ctx {
  const stops = INKS[cfg.ink] ?? INKS.aurora;
  const ink: Ink = { stops, eye: cfg.eye };
  const u = cfg.size / VIEW_SPAN;
  const defs = defsSvg(ink);
  return {
    ...cfg,
    inkName: cfg.ink,
    u,
    stepMs: 1000 / fps,
    ink,
    defs,
    baseDefs: (shape) => defsSvg(ink, (SHAPES[shape] ?? SHAPES.star).path),
  };
}

/** A point in viewBox units as points from the mark's top left. */
const at = (c: Ctx, x: number, y: number) => ({ x: (x + BLEED) * c.u, y: (y + BLEED) * c.u });
const box = (c: Ctx, r: Rect) => ({ ...at(c, r.x, r.y), w: r.w * c.u, h: r.h * c.u });

const steps = (c: Ctx, periodMs: number) => Math.max(1, Math.round(periodMs / c.stepMs));

/** Snaps a point offset to whole device pixels so `FlipSlot` never emits no-op frames. */
const snapPx = (v: number, dpr: number) => Math.round(v * dpr) / dpr;

/**
 * Cells of one drawing per step, deduplicated, as a sheet flipped by an engine `FlipSlot` loop.
 * Optional `offsets` translate each step inside a padded clip box without extra cells or `<box>` wrappers.
 */
function flip(
  c: Ctx,
  key: string,
  cells: readonly string[],
  crop: Rect,
  repeat: boolean,
  opts?: { defs?: string; offsets?: readonly { dx: number; dy: number }[]; padX?: number; padY?: number },
): Drawing {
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
  const defs = opts?.defs ?? c.defs;
  const place = box(c, crop);
  const offsets = opts?.offsets;
  let maxDx = opts?.padX ?? 0;
  let maxDy = opts?.padY ?? 0;
  if (offsets) {
    for (const o of offsets) {
      if (Math.abs(o.dx) > maxDx) maxDx = Math.abs(o.dx);
      if (Math.abs(o.dy) > maxDy) maxDy = Math.abs(o.dy);
    }
  }
  const hasMotion = unique.length > 1 || maxDx > 0 || maxDy > 0;
  if (!hasMotion) return { kind: "image", key, ...place, svg: singleSvg(unique[0]!, crop, defs) };
  const padX = maxDx > 0 ? Math.ceil(maxDx * c.dpr) / c.dpr : 0;
  const padY = maxDy > 0 ? Math.ceil(maxDy * c.dpr) / c.dpr : 0;
  const layout = layoutSheet(unique.length, place.w, place.h, c.dpr, padX, padY);
  const poses: Pose[] = order.map((i, k) => {
    const p = cellAt(layout, i);
    const o = offsets?.[k];
    const x = o ? -p.x + snapPx(o.dx, c.dpr) : -p.x;
    const y = o ? -p.y + snapPx(o.dy, c.dpr) : -p.y;
    return { x, y };
  });
  const loop = steppedLoop(poses, c.stepMs, { repeat });
  if (!loop && unique.length === 1 && (!offsets || (Math.abs(offsets[0]!.dx) < 1e-4 && Math.abs(offsets[0]!.dy) < 1e-4))) {
    return { kind: "image", key, ...place, svg: singleSvg(unique[0]!, crop, defs) };
  }
  return { kind: "flip", key, x: place.x - padX, y: place.y - padY, layout, svg: sheetSvg(unique, layout, crop, defs), loop, still: poses[0]! };
}

const sample = (sim: MarkSim, from: number, n: number, stepMs: number, opts?: { eyes?: boolean }) => {
  const out: Look[] = [];
  for (let k = 0; k < n; k++) out.push(sim.look(from + k * stepMs, opts));
  return out;
};

/** Transition strips by what they show, so a mark entering the way one did before (every freshly mounted working mark) reuses its drawing. */
const STRIPS = new Map<string, Drawing>();

/** The whole mark at each step from `sim`'s current time, until it settles: one strip played once, under a key of its own so it plays again. */
export function transitionLayers(cfg: MarkConfig, sim: MarkSim, epoch: number): MarkNode[] {
  const s = sim.rebased();
  const id = JSON.stringify(cfg) + s.signature();
  let strip = STRIPS.get(id);
  if (!strip) {
    const c = ctxOf(cfg, fpsFor(cfg.size));
    const n = steps(c, TRANSITION_MS) + 1;
    const cells = sample(s, 0, n, c.stepMs).map((look) => lookSvg(look, c.ink, undefined, undefined, c.glow));
    strip = flip(c, "", cells, VIEW, false);
    STRIPS.set(id, strip);
    if (STRIPS.size > 8) STRIPS.delete(STRIPS.keys().next().value!);
  }
  return [{ ...strip, key: `t${epoch}` }];
}

/** The mark at `sim`'s current time, still. */
export function stillLayers(cfg: MarkConfig, sim: MarkSim, epoch: number): MarkNode[] {
  const c = ctxOf(cfg);
  return [{ kind: "image", key: `p${epoch}`, ...box(c, VIEW), svg: singleSvg(lookSvg(sim.rebased().look(0), c.ink, "0", undefined, c.glow), VIEW, c.defs) }];
}

const bodyScale = (a: Activity | null) => (a ? BODY_R[a] : C) / C;

/** The eyes at `pts` with lids at `blink`, scaled about `(C, C)` and optionally rotated about their own midpoint. */
function eyeCell(state: StellaCharacterState, shape: StellaCharacterShape, scale: number, pts: readonly Point[], blink: number): Point[][] {
  const sh = SHAPES[shape] ?? SHAPES.star;
  const out = [0, 1].map(() => Array.from({ length: pts.length }, (): Point => [0, 0]));
  placeEyes(eyeLayout(sh.face, state, 1, blink), pts, sh.ring, 0, 0, 0, null, out);
  for (const e of out)
    for (const p of e) {
      p[0] = C + (p[0] - C) * scale;
      p[1] = C + (p[1] - C) * scale;
    }
  return out;
}

const eyeCrop = (sets: Point[][][], pad = 3) => boundsOf(sets.flat(), pad);

/** Quantizes a value onto a symmetric step grid so mirrored animation halves share identical cell strings. */
const quant = (v: number, step: number) => Math.round(v / step) * step;

/** Period (ms) of the eye-carrying motion so `eyeSchedule` aligns cleanly with it. */
function motionPeriodMs(motion: EyeMotion): number | undefined {
  switch (motion.kind) {
    case "none":
      return undefined;
    case "turn":
      return TURN_MS;
    case "scan":
      return SCAN_MS;
    case "squeeze":
      return SQ_CYCLE;
    case "progress":
      return TIMING.progress.sway;
    case "idle":
      return AMBIENT_WINDOW_MS;
  }
}

/**
 * The eyes' steady loop for `state`, composed with `motion` into a single `FlipSlot` (no `<box>`
 * wrapper, no `scaleLevels`) so every frame takes Rune's `loop_step()` fast path.
 */
export function eyeLoop(cfg: MarkConfig, state: StellaCharacterState, shape: StellaCharacterShape, activity: Activity | null, motion: EyeMotion): MarkNode | null {
  if (activity === "dots" || activity === "standby") return null;
  const baseFps =
    motion.kind === "none"
      ? 60
      : motion.kind === "idle"
        ? 30
        : motion.kind === "progress"
          ? 30
          : steadyFps(cfg.size, activity);
  const c = ctxOf(cfg, baseFps);
  const bScale = bodyScale(activity);
  const periodMs = motionPeriodMs(motion);
  const alignSteps = periodMs ? steps(c, periodMs) : undefined;
  const sched = eyeSchedule(state, c.stepMs, alignSteps);
  const key = `e-${state}-${shape}-${activity}-${motion.kind}-${motion.kind === "none" ? 0 : Math.round(motion.clock)}`;

  const qStep = (s: (typeof sched)[number]) => ({
    from: s.from,
    to: s.to,
    mix: s.mix >= 1 ? 1 : quant(s.mix, 1 / 8),
    blink: s.blink >= 0.995 ? 1 : quant(s.blink, 1 / 12),
  });
  const eyePtsAt = (s: (typeof sched)[number], scale: number) => {
    const qs = qStep(s);
    return eyeCell(state, shape, scale, eyeStepPoints(qs), qs.blink);
  };

  if (motion.kind === "none") {
    const sets = sched.map((s) => eyePtsAt(s, bScale));
    return flip(c, key, sets.map((e) => eyesSvg(e, c.ink.eye)), eyeCrop(sets), true);
  }

  const sh = SHAPES[shape] ?? SHAPES.star;
  const lay = eyeLayout(sh.face, state, 1, 1);
  const eyeCenterX = C + (lay.socketX - C) * bScale;
  const eyeCenterY = C + (lay.socketY - C) * bScale;

  if (motion.kind === "turn") {
    const sets = sched.map((s) => eyePtsAt(s, bScale));
    const offsets = sched.map((_, k) => {
      const t = motion.clock + k * c.stepMs;
      return { dx: 0, dy: turnAt(t).eyeLift * c.u };
    });
    return flip(c, key, sets.map((e) => eyesSvg(e, c.ink.eye)), eyeCrop(sets), true, { offsets });
  }

  if (motion.kind === "idle") {
    const sets = sched.map((s) => eyePtsAt(s, bScale));
    const offsets = sched.map((_, k) => {
      const amb = ambientTargets(motion.clock + k * c.stepMs);
      return { dx: amb.bobX * c.u, dy: amb.bobY * c.u };
    });
    return flip(c, key, sets.map((e) => eyesSvg(e, c.ink.eye)), eyeCrop(sets), true, { offsets });
  }

  if (motion.kind === "progress") {
    const sets = sched.map((s) => eyePtsAt(s, bScale));
    const offsets = sched.map((_, k) => {
      const rad = (swayAt(motion.clock + k * c.stepMs, TIMING.progress.sway) * Math.PI) / 180;
      const dx0 = eyeCenterX - C;
      const dy0 = eyeCenterY - C;
      const dx = (dx0 * Math.cos(rad) - dy0 * Math.sin(rad) - dx0) * c.u;
      const dy = (dx0 * Math.sin(rad) + dy0 * Math.cos(rad) - dy0) * c.u;
      return { dx, dy };
    });
    return flip(c, key, sets.map((e) => eyesSvg(e, c.ink.eye)), eyeCrop(sets), true, { offsets });
  }

  if (motion.kind === "scan") {
    const baseSets = sched.map((s) => eyePtsAt(s, bScale));
    // Widen eye crop slightly so ±10° rotated eye corners stay comfortably inside.
    const crop = eyeCrop(baseSets, 8);
    const rotCx = eyeCenterX;
    const rotCy = eyeCenterY;
    const cells: string[] = [];
    const offsets: { dx: number; dy: number }[] = [];
    for (let k = 0; k < sched.length; k++) {
      const sc = scanAt(motion.clock + k * c.stepMs);
      const qDeg = quant(sc.rotDeg, 2.5);
      const tf = Math.abs(qDeg) > 0.01 ? `rotate(${qDeg} ${rotCx.toFixed(1)} ${rotCy.toFixed(1)})` : undefined;
      cells.push(eyesSvg(baseSets[k]!, c.ink.eye, undefined, tf));
      const rad = (sc.rotDeg * Math.PI) / 180;
      const gx = eyeCenterX - C + sc.gazeX * bScale;
      const gy = eyeCenterY - C + sc.gazeY * bScale;
      const rx = sc.tx + gx * Math.cos(rad) - gy * Math.sin(rad) - (eyeCenterX - C);
      const ry = sc.ty + gx * Math.sin(rad) + gy * Math.cos(rad) - (eyeCenterY - C);
      offsets.push({ dx: rx * c.u, dy: ry * c.u });
    }
    return flip(c, key, cells, crop, true, { offsets });
  }

  // motion.kind === "squeeze": quantize eye scale into ~5 levels inside one `FlipSlot`, translate via offsets.
  const l0: Point = [lay.socketX - lay.half, lay.socketY];
  const r0: Point = [lay.socketX + lay.half, lay.socketY];
  const mx0 = (l0[0] + r0[0]) / 2;
  const my0 = l0[1];
  const allSets: Point[][][] = [];
  const offsets: { dx: number; dy: number }[] = [];
  const sim = new MarkSim(state, shape, c.size, c.stepMs, 0);
  sim.activityStart = -motion.clock;
  const cycleSteps = steps(c, SQ_CYCLE);
  const cycleMetrics = Array.from({ length: cycleSteps }, (_, i) => {
    const t = i * c.stepMs;
    const look = sim.clone().look(t, { eyes: false });
    const warp = squeezeWarp(squeezeBand(motion.clock + t, 0), 1, SQ_FACE_GIVE);
    const b = look.body;
    const place = ([px, py]: Point): Point => {
      const [wx, wy] = warp(px, py);
      return [b.tx + (wx - C) * b.sx, b.ty + (wy - C) * b.sy];
    };
    const l1 = place(l0);
    const r1 = place(r0);
    const sc = (r1[0] - l1[0]) / (r0[0] - l0[0]);
    const mx1 = (l1[0] + r1[0]) / 2;
    const my1 = (l1[1] + r1[1]) / 2;
    const qScale = quant(sc, 0.04);
    return {
      qScale,
      dx: (mx1 - C - qScale * (mx0 - C)) * c.u,
      dy: (my1 - C - qScale * (my0 - C)) * c.u,
    };
  });
  for (let k = 0; k < sched.length; k++) {
    const m = cycleMetrics[k % cycleSteps]!;
    const pts = eyePtsAt(sched[k]!, bScale * m.qScale);
    allSets.push(pts);
    offsets.push({ dx: m.dx, dy: m.dy });
  }
  return flip(c, key, allSets.map((e) => eyesSvg(e, c.ink.eye)), eyeCrop(allSets), true, { offsets });
}

/** The eyes settling from where `sim` has them now onto its state's first pose, played once. */
export function eyeIntro(cfg: MarkConfig, sim: MarkSim, epoch: number): MarkNode | null {
  if (sim.activity === "dots" || sim.activity === "standby") return null;
  const c = ctxOf(cfg, sheetFps(cfg.size, EYE_INTRO_MS));
  const s = sim.clone();
  const scale = bodyScale(sim.activity);
  const sets: Point[][][] = [];
  for (let k = 0; k <= steps(c, EYE_INTRO_MS); k++) {
    const t = sim.time + k * c.stepMs;
    s.advance(t);
    const eye = s.eyeAt(t);
    sets.push(eyeCell(s.state, s.shapeName, scale, eye.pts, eye.blink));
  }
  return flip(c, `ei${epoch}`, sets.map((e) => eyesSvg(e, c.ink.eye)), eyeCrop(sets), false);
}

/** Sparkles flying out of the mark from now, played once. */
export function burstLayer(cfg: MarkConfig, count: number, epoch: number): { node: MarkNode; ms: number } {
  const c = ctxOf(cfg, 60);
  const stepMs = 1000 / 60;
  let live: Particle[] = spawnParticles(count, (a, b) => a + Math.random() * (b - a));
  const cells: string[] = [];
  while (live.length && cells.length < 75) {
    cells.push(particlesSvg(live));
    live = live.filter((p) => stepParticle(p, stepMs / 1000));
  }
  cells.push("");
  const node = flip({ ...c, stepMs }, `b${epoch}`, cells, VIEW, false);
  return { node, ms: cells.length * stepMs };
}

/** A pulsing glow rendered as a pure `FlipSlot` (no `scaleLevels`), waking only when its radius shifts by ≥0.5 device px. */
function glowFlip(c: Ctx, key: string, periodMs: number, clock: number, baseScale: number, opacity: number): MarkNode {
  const gCtx = { ...c, stepMs: 1000 / 30 };
  const n = steps(gCtx, periodMs);
  const grain = 0.5 / c.dpr / Math.max(1, (c.size / 2) * baseScale);
  const cells = Array.from({ length: n }, (_, k) => {
    const t = clock + k * gCtx.stepMs;
    const sc = quant(baseScale * pulseAt(t, periodMs), grain);
    return glowCircleSvg(C, C, sc, opacity);
  });
  return flip(gCtx, key, cells, VIEW, true);
}

const STEADY = new Map<string, MarkScene["layers"]>();

/**
 * The layers that loop once `state` has settled, `activityClock` and `ambientClock` (ms) into its
 * activity's and the idle drift's loops: pure `FlipSlot` sheets and GPU `RotationSlot` icons, so
 * every frame runs through Rune's `loop_step()` fast path.
 */
export function steadyLayers(cfg: MarkConfig, state: StellaCharacterState, shape: StellaCharacterShape, activityClock: number, ambientClock: number): MarkScene["layers"] {
  const key = JSON.stringify([cfg, state, shape, Math.round(activityClock), Math.round(ambientClock)]);
  const hit = STEADY.get(key);
  if (hit) return hit;
  const layers = buildSteady(cfg, state, shape, activityClock, ambientClock);
  STEADY.set(key, layers);
  if (STEADY.size > 16) STEADY.delete(STEADY.keys().next().value!);
  return layers;
}

function buildSteady(cfg: MarkConfig, state: StellaCharacterState, shape: StellaCharacterShape, activityClock: number, ambientClock: number): MarkScene["layers"] {
  const a = ACTIVITY_OF[state] ?? null;
  const fps = steadyFps(cfg.size, a);
  const c = ctxOf(cfg, fps);
  const sim = new MarkSim(state, shape, c.size, c.stepMs, 0);
  sim.activityStart = -activityClock;
  sim.ambientStart = -ambientClock;
  sim.bounceStart = a === "dots" ? -activityClock : null;
  const id = `${state}-${shape}-${Math.round(activityClock)}-${Math.round(ambientClock)}`;
  const looks = (periodMs: number) => sample(sim.clone(), 0, steps(c, periodMs), c.stepMs, { eyes: false });
  const clocks = (periodMs: number, from: number) => Array.from({ length: steps(c, periodMs) }, (_, k) => from + k * c.stepMs);
  const layers: MarkNode[] = [];
  const s = bodyScale(a);
  const bDefs = c.baseDefs(shape);

  if (a === "dots") {
    const cells = looks(TIMING.dots.period).map((l) => lookSvg(l, c.ink, undefined, { glow: true, dots: true, body: true }, c.glow));
    return [flip(c, `d-${id}`, cells, VIEW, true)];
  }

  if (a === "standby") {
    const sbCtx = ctxOf(cfg, 30);
    const n = steps(sbCtx, STANDBY_BREATH_MS);
    const eyePts = eyeCell(state, shape, s, eyeStepPoints({ from: "sleepy", to: "sleepy", mix: 1, blink: 1 }), 1);
    const eyeMarkup = eyesSvg(eyePts, sbCtx.ink.eye);
    const cells = Array.from({ length: n }, (_, k) => {
      const t = activityClock + k * sbCtx.stepMs;
      const alpha = quant(standbyAt(t, 1), 1 / 64);
      const glow = sbCtx.glow ? glowCircleSvg(C, C, quant(s * pulseAt(t, TIMING.standby.pulse), 0.01), 0.55) : "";
      return `${glow}<g opacity="${alpha.toFixed(3)}">${rigidBodySvg(C, C, 0, s, s)}${eyeMarkup}</g>`;
    });
    return [flip(sbCtx, `sb-${id}`, cells, VIEW, true, { defs: bDefs })];
  }

  if (!a) {
    // Idle / happy / celebrate / confused / sad / waking: slow ambient bob + breathe in one `FlipSlot`.
    const n = steps(c, AMBIENT_WINDOW_MS);
    const scaleGrain = 0.5 / c.dpr / Math.max(1, c.size / 2);
    const posGrain = 0.5 / c.dpr / Math.max(1e-4, c.u);
    const cells = Array.from({ length: n }, (_, k) => {
      const t = ambientClock + k * c.stepMs;
      const amb = ambientTargets(t);
      const bx = quant(amb.bobX, posGrain);
      const by = quant(amb.bobY, posGrain);
      const br = quant(amb.breathe, scaleGrain);
      const glow = c.glow ? glowCircleSvg(C + bx, C + by, quant(amb.breathe * restPulseAt(t), scaleGrain), 0.55) : "";
      return glow + rigidBodySvg(C + bx, C + by, 0, br, br);
    });
    layers.push(flip(c, `ib-${id}`, cells, VIEW, true, { defs: bDefs }));
    layers.push({ kind: "eyes", motion: { kind: "idle", clock: ambientClock } });
    return layers;
  }

  if (c.glow) {
    layers.push(glowFlip(c, `gl-${id}`, TIMING[a].pulse, activityClock, s, a === "twinkle" ? 1 : 0.55));
  }

  if (a === "radar") {
    const cells = looks(RADAR_IMAGE_MS).map((l) => lookSvg(l, c.ink, undefined, { decor: true }));
    layers.push(flip(c, `r-${id}`, cells, VIEW, true));
    layers.push({ kind: "image", key: `b-${id}`, ...box(c, VIEW), svg: singleSvg(rigidBodySvg(C, C, 0, s, s), VIEW, bDefs) });
    layers.push({ kind: "eyes", motion: { kind: "none" } });
    return layers;
  }

  if (a === "progress") {
    const first = sim.clone().look(0, { eyes: false });
    const arc = first.arc!;
    const color = c.ink.stops[2]?.[0] ?? "#4878db";
    // Native GPU-rotated `<icon>` (`RotationSlot`): crisp 120+ FPS, 0 sprite memory, 1 render pass.
    layers.push({
      kind: "spinIcon",
      key: `a-${id}`,
      name: "stella-progress-arc",
      svg: progressArcIconBody(arc),
      view: VIEW_SPAN,
      size: c.size,
      color,
      opacity: arc.opacity,
      period: PROGRESS_MS / 1000,
    });
    const swCtx = ctxOf(cfg, 30);
    const degGrain = 0.25;
    const cells = Array.from({ length: steps(swCtx, TIMING.progress.sway) }, (_, k) => {
      const deg = quant(swayAt(activityClock + k * swCtx.stepMs, TIMING.progress.sway), degGrain);
      return rigidBodySvg(C, C, deg, s, s);
    });
    layers.push(flip(swCtx, `b-${id}`, cells, VIEW, true, { defs: bDefs }));
    layers.push({ kind: "eyes", motion: { kind: "progress", clock: activityClock } });
    return layers;
  }

  if (a === "scan") {
    // Exact symmetry deduplication: map the return hop (0.50..0.76) onto the outbound hop's sample grid.
    const n = steps(c, SCAN_MS);
    const hopSteps = Math.max(1, Math.round(n * 0.26));
    const cells = clocks(SCAN_MS, activityClock).map((t) => {
      const p = (((t / SCAN_MS) % 1) + 1) % 1;
      let sampleT = t;
      if (p >= 0.5 && p < 0.76) {
        const u = (p - 0.5) / 0.26;
        const mirrorIdx = Math.round((1 - u) * hopSteps);
        sampleT = (mirrorIdx / hopSteps) * 0.26 * SCAN_MS;
      } else if (p < 0.26) {
        const u = p / 0.26;
        const idx = Math.round(u * hopSteps);
        sampleT = (idx / hopSteps) * 0.26 * SCAN_MS;
      }
      const sc = scanAt(sampleT);
      return rigidBodySvg(C + sc.tx, C + sc.ty, sc.rotDeg, s, s);
    });
    layers.push(flip(c, `b-${id}`, cells, VIEW, true, { defs: bDefs }));
    layers.push({ kind: "eyes", motion: { kind: "scan", clock: activityClock } });
    return layers;
  }

  if (a === "turn") {
    const cells = clocks(TURN_MS, activityClock).map((t) => {
      const tr = turnAt(t);
      return turnBodySvg(c.ink, tr.angle, s * tr.scale);
    });
    layers.push(flip(c, `b-${id}`, cells, VIEW, true, { defs: bDefs }));
    layers.push({ kind: "eyes", motion: { kind: "turn", clock: activityClock } });
    return layers;
  }

  if (a === "twinkle") {
    const cells = looks(TWINKLE_MS).map((l) => lookSvg(l, c.ink, undefined, { body: true }));
    layers.push(flip(c, `b-${id}`, cells, VIEW, true));
    layers.push({ kind: "eyes", motion: { kind: "none" } });
    return layers;
  }

  // a === "squeeze"
  const cells = looks(SQ_CYCLE).map((l) => lookSvg(l, c.ink, undefined, { body: true }));
  layers.push(flip(c, `b-${id}`, cells, VIEW, true));
  layers.push({ kind: "eyes", motion: { kind: "squeeze", clock: activityClock } });
  return layers;
}
