import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { createStellaMark, VIEWBOX, type StellaCharacterShape, type StellaCharacterState, type StellaMarkHandle } from "@/ui/stella-character/rig";
import type { HostElement } from "../../host/reconciler";
import { useTokens } from "../theme";

export type StellaCharacterProps = {
  size: number | null;
  state?: StellaCharacterState;
  shape?: StellaCharacterShape;
  ink?: "aurora" | "vivid";
  eyeColor?: string;
  glow?: boolean;
  paused?: boolean;
  followPointer?: boolean;
  handleRef?: MutableRefObject<StellaMarkHandle | null>;
};

type Node = {
  tagName: string;
  parentNode: Node | null;
  attributes: Map<string, string>;
  style: { getPropertyValue(name: string): string };
  childNodes: Node[];
  animate?: unknown;
};

const SVG_TAGS: Record<string, string> = { lineargradient: "linearGradient", radialgradient: "radialGradient", clippath: "clipPath" };
const SKIPPED_ATTRS = new Set(["style", "class", "aria-hidden", "pointer-events"]);
const [VIEW_X, VIEW_Y, VIEW_SPAN] = VIEWBOX.split(" ").map(Number) as [number, number, number, number];

type Running = { frames: Keyframe[]; duration: number; delay: number; iterations: number; start: number; pausedAt: number | null; done: boolean };

/** A layer span's transform as the rig writes it (`translateY(%) scale(sx, sy)`): lift in % of the viewBox span. */
type Pose = { lift: number; sx: number; sy: number };
type Look = { pose: Pose; opacity: number };
const REST: Pose = { lift: 0, sx: 1, sy: 1 };

/** A keyframe or style value; empty or missing means "not set", as WAAPI ignores invalid keyframe values. */
const poseOf = (css: unknown): Pose | null => {
  const s = typeof css === "string" ? css.trim() : "";
  if (!s) return null;
  if (s === "none") return REST;
  const lift = /translateY\(([-\d.e]+)%\)/.exec(s);
  const scale = /scale\(([-\d.e]+)(?:,\s*([-\d.e]+))?\)/.exec(s);
  return { lift: lift ? parseFloat(lift[1]!) : 0, sx: scale ? parseFloat(scale[1]!) : 1, sy: scale ? parseFloat(scale[2] ?? scale[1]!) : 1 };
};
const opacityOf = (value: unknown): number | null => {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
};
const poseCss = ({ lift, sx, sy }: Pose) => (lift === 0 && sx === 1 && sy === 1 ? "none" : `translateY(${lift}%) scale(${sx}, ${sy})`);

/** WAAPI on the rig's layer spans (the working dots' bounce and its release), sampled when the frame is drawn. */
const animations = new WeakMap<Node, Running>();

/** What the element shows with no animation: its inline style. */
const underlying = (el: Node): Look => ({
  pose: poseOf(el.style.getPropertyValue("transform")) ?? REST,
  opacity: opacityOf(el.style.getPropertyValue("opacity")) ?? 1,
});

/**
 * The element's look now: its running animation interpolated between keyframes (by offset,
 * linear), over its inline style. A run in its delay or past its end shows the inline style
 * (fill "none"); a paused one holds where it paused.
 */
const lookOf = (el: Node): Look => {
  const base = underlying(el);
  const run = animations.get(el);
  if (!run || run.done) return base;
  const local = (run.pausedAt ?? performance.now()) - run.start - run.delay;
  if (local < 0 || local >= run.duration * run.iterations) return base;
  const u = (local % run.duration) / run.duration;
  const frames = run.frames;
  const last = frames.length - 1;
  if (last < 0) return base;
  const offset = (i: number) => (typeof frames[i]!.offset === "number" ? (frames[i]!.offset as number) : last === 0 ? 0 : i / last);
  let i = 0;
  while (i < last - 1 && u >= offset(i + 1)) i++;
  const a = frames[i]!;
  const b = frames[Math.min(i + 1, last)]!;
  const span = offset(Math.min(i + 1, last)) - offset(i);
  const k = span > 0 ? Math.min(1, Math.max(0, (u - offset(i)) / span)) : 0;
  const mix = (x: number, y: number) => x + (y - x) * k;
  const pa = poseOf(a.transform) ?? base.pose;
  const pb = poseOf(b.transform) ?? base.pose;
  const oa = opacityOf(a.opacity) ?? base.opacity;
  const ob = opacityOf(b.opacity) ?? base.opacity;
  return { pose: { lift: mix(pa.lift, pb.lift), sx: mix(pa.sx, pb.sx), sy: mix(pa.sy, pb.sy) }, opacity: mix(oa, ob) };
};

/**
 * The rig reads `getComputedStyle(el)` to start a release from where the bounce is. Its spans are
 * detached and their animations are ours, so the host's answer (Rune's DOM gives the inline style,
 * a browser gives empty strings for a detached element) would say opacity "" and the release would
 * start from nothing. Each rig element answers for itself through this registry symbol, which stays
 * the same across hot swaps.
 */
const COMPUTED = Symbol.for("stella.character.computedStyle");
const computedStyleOf = (el: Node) => {
  const { pose, opacity } = lookOf(el);
  const values: Record<string, string> = { transform: poseCss(pose), opacity: String(opacity) };
  return { ...values, getPropertyValue: (name: string) => values[name] ?? el.style.getPropertyValue(name) };
};
const installComputedStyle = () => {
  const g = globalThis as unknown as Record<PropertyKey, unknown> & { getComputedStyle?: (el: unknown, pseudo?: string | null) => unknown };
  const host = g.getComputedStyle;
  if (typeof host !== "function" || (host as unknown as Record<PropertyKey, unknown>)[COMPUTED]) return;
  const answer = (el: unknown, pseudo?: string | null) => {
    const own = (el as Record<PropertyKey, unknown> | null)?.[COMPUTED];
    return typeof own === "function" ? own() : host.call(globalThis, el, pseudo);
  };
  (answer as unknown as Record<PropertyKey, unknown>)[COMPUTED] = true;
  g.getComputedStyle = answer;
};

const fakeAnimate = (el: Node, live: Set<Running>) => (frames: Keyframe[], options: KeyframeAnimationOptions | number) => {
  const opts = typeof options === "number" ? { duration: options } : options;
  const run: Running = {
    frames,
    duration: Number(opts.duration) || 1,
    delay: opts.delay ?? 0,
    iterations: opts.iterations ?? 1,
    start: performance.now(),
    pausedAt: null,
    done: false,
  };
  animations.set(el, run);
  live.add(run);
  return {
    get playState() {
      return run.done ? "finished" : run.pausedAt !== null ? "paused" : "running";
    },
    pause() {
      if (run.pausedAt === null) run.pausedAt = performance.now();
    },
    play() {
      if (run.pausedAt === null) return;
      run.start += performance.now() - run.pausedAt;
      run.pausedAt = null;
    },
    cancel() {
      run.done = true;
      live.delete(run);
      if (animations.get(el) === run) animations.delete(el);
    },
    finish() {
      this.cancel();
    },
    finished: Promise.resolve(),
    addEventListener() {},
  };
};

/** Whether a WAAPI run still changes what it samples (paused runs hold one frame). */
const moving = (run: Running) => !run.done && run.pausedAt === null && performance.now() - run.start - run.delay < run.duration * run.iterations;

/** The host DOM's change feed (Rune's `document.observeElementChanges`), when there is one. */
type ChangeFeed = (listener: (change: { element: unknown }) => void) => () => void;
const changeFeed = (): ChangeFeed | null => (document as unknown as { observeElementChanges?: ChangeFeed }).observeElementChanges ?? null;

const within = (el: unknown, root: Node) => {
  for (let n = el as Node | null, depth = 0; n && depth < 64; n = n.parentNode, depth++) if (n === root) return true;
  return false;
};

const pct = (value: string, axis: "x" | "y") => (axis === "x" ? VIEW_X : VIEW_Y) + (parseFloat(value) / 100) * VIEW_SPAN;

/** A layer span's look (`translateY(%) scale(sx, sy)` about a % origin) as an SVG transform in viewBox units. */
const spanTransform = (span: Node): { transform: string; opacity: number } => {
  const { pose, opacity } = lookOf(span);
  if (pose.lift === 0 && pose.sx === 1 && pose.sy === 1) return { transform: "", opacity: Math.round(opacity * 1000) / 1000 };
  const [ox = "50%", oy = "50%"] = span.style.getPropertyValue("transform-origin").split(/\s+/);
  const x = pct(ox, "x");
  const y = pct(oy, "y");
  const ty = (pose.lift / 100) * VIEW_SPAN;
  return { transform: `translate(${x} ${y + ty}) scale(${pose.sx.toFixed(4)} ${pose.sy.toFixed(4)}) translate(${-x} ${-y})`, opacity: Math.round(opacity * 1000) / 1000 };
};

const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const serialize = (el: Node, resolve: (value: string) => string): string => {
  if (el.style.getPropertyValue("display") === "none") return "";
  const raw = el.tagName.toLowerCase();
  const kids = el.childNodes.map((child) => serialize(child, resolve)).join("");
  if (raw === "svg") return kids;
  if (raw === "span") {
    const { transform, opacity } = spanTransform(el);
    if (!transform && opacity === 1) return kids;
    return `<g${transform ? ` transform="${transform}"` : ""}${opacity !== 1 ? ` opacity="${opacity}"` : ""}>${kids}</g>`;
  }
  const tag = SVG_TAGS[raw] ?? raw;
  let attrs = "";
  for (const [name, value] of el.attributes) if (!SKIPPED_ATTRS.has(name)) attrs += ` ${name}="${escape(resolve(value))}"`;
  const styled = el.style.getPropertyValue("opacity");
  if (styled && !el.attributes.has("opacity")) attrs += ` opacity="${styled}"`;
  return `<${tag}${attrs}>${kids}</${tag}>`;
};

/** desktop-ui's `StellaCharacter`: its rig runs unchanged on a detached DOM, and each frame it draws is handed to the engine as one SVG, set on the vector directly rather than through a render. */
export function StellaCharacter({ size, state = "idle", shape = "star", ink = "aurora", eyeColor, glow = false, paused = false, followPointer = false, handleRef }: StellaCharacterProps) {
  const t = useTokens();
  const [svg, setSvg] = useState("");
  const vector = useRef<HostElement | null>(null);
  const markRef = useRef<StellaMarkHandle | null>(null);
  const motion = useRef({ state, shape, paused });
  motion.current = { state, shape, paused };
  const resumeDrawing = useRef(() => {});
  const colours = useRef<Record<string, string>>({});
  colours.current = { ...t.vars, "--fg": t.c.foreground };

  useLayoutEffect(() => {
    const host = document.createElement("span") as unknown as HTMLElement;
    const live = new Set<Running>();
    const createElement = document.createElement.bind(document);
    const createElementNS = document.createElementNS.bind(document);
    installComputedStyle();
    const adopt = (el: Node) => {
      el.animate = fakeAnimate(el, live);
      (el as unknown as Record<PropertyKey, unknown>)[COMPUTED] = () => computedStyleOf(el);
      return el;
    };
    document.createElement = ((tag: string) => adopt(createElement(tag) as unknown as Node)) as typeof document.createElement;
    document.createElementNS = ((ns: string, tag: string) => adopt(createElementNS(ns, tag) as unknown as Node)) as typeof document.createElementNS;
    let mark: StellaMarkHandle;
    try {
      mark = createStellaMark(host, { size, ink, glow, followPointer, visibilityGate: false, ...motion.current, ...(eyeColor ? { eyeColor } : {}) });
    } finally {
      document.createElement = createElement;
      document.createElementNS = createElementNS;
    }
    markRef.current = mark;
    if (handleRef) handleRef.current = mark;
    const resolve = (value: string) =>
      value.includes("var(")
        ? value.replace(/var\((--[\w-]+)(?:,\s*([^)]+))?\)/g, (_m, name: string, fallback?: string) => colours.current[name] ?? fallback?.trim() ?? "#000")
        : value;
    let last = "";
    let raf = 0;
    const root = mark.el as unknown as Node;
    const feed = changeFeed();
    // With the host's change feed, a frame is drawn only after the rig changed its own subtree
    // (the ambient motion steps ~16 times a second) or while a WAAPI run moves, instead of
    // serializing the whole drawing on every animation frame to find out. As in a browser, a run
    // the rig didn't pause plays to its end while it is paused.
    let dirty = true;
    // Whether the last drawing sampled a moving run, so the frame after it ends draws where it settled.
    let moved = false;
    const animating = () => {
      let any = false;
      for (const run of live) {
        if (moving(run)) any = true;
        else if (run.pausedAt === null) live.delete(run);
      }
      return any;
    };
    const draw = () => {
      raf = 0;
      const moves = animating();
      const keepGoing = feed ? moves : !motion.current.paused || moves;
      if (keepGoing) raf = requestAnimationFrame(draw);
      if (feed && !dirty && !moves && !moved) return;
      moved = moves;
      dirty = false;
      const next = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX}">${serialize(root, resolve)}</svg>`;
      if (next === last) return;
      last = next;
      if (vector.current) vector.current.set({ svg: next });
      else setSvg(next);
    };
    // Drawn right after the rig's frame (a microtask), so its changes show on the same frame.
    let queued = false;
    let alive = true;
    const schedule = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (alive && dirty) {
          if (raf) cancelAnimationFrame(raf);
          draw();
        }
      });
    };
    const unsubscribe = feed?.((change) => {
      if (within(change.element, root)) {
        dirty = true;
        schedule();
      }
    });
    draw();
    resumeDrawing.current = () => {
      dirty = true;
      if (!raf) draw();
    };
    return () => {
      alive = false;
      unsubscribe?.();
      resumeDrawing.current = () => {};
      cancelAnimationFrame(raf);
      markRef.current = null;
      if (handleRef?.current === mark) handleRef.current = null;
      mark.destroy();
    };
  }, [size, ink, glow, eyeColor, followPointer, handleRef]);

  useEffect(() => {
    markRef.current?.setState(state);
  }, [state]);

  useEffect(() => {
    markRef.current?.setShape(shape);
  }, [shape]);

  useEffect(() => {
    if (paused) markRef.current?.pause();
    else markRef.current?.resume();
  }, [paused]);

  useEffect(() => resumeDrawing.current());

  const px = size ?? 22;
  return svg ? <vector ref={vector} svg={svg} w={px} h={px} shrink={false} inert /> : <box w={px} h={px} shrink={false} />;
}
