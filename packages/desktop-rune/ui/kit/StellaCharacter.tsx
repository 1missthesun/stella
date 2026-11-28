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
  /** How often the idle drift steps (see the rig's `ambientMaxFps`). */
  ambientFps?: number;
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

/** WAAPI on the rig's layer spans (the working dots' bounce), sampled when the frame is drawn. */
const animations = new WeakMap<Node, Running>();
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

const sampleFrame = (run: Running, at: number): Keyframe | null => {
  if (run.done) return null;
  const now = run.pausedAt ?? at;
  const local = now - run.start - run.delay;
  if (local < 0) return run.frames[0] ?? null;
  const iteration = Math.floor(local / run.duration);
  if (iteration >= run.iterations) return null;
  const u = (local % run.duration) / run.duration;
  const index = Math.min(run.frames.length - 1, Math.round(u * (run.frames.length - 1)));
  return run.frames[index] ?? null;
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

/** A layer span's CSS transform (`translateY(%) scale(sx, sy)` about a % origin) in viewBox units. */
const spanTransform = (span: Node, at: number): { transform: string; opacity: number } => {
  const frame = animations.has(span) ? sampleFrame(animations.get(span)!, at) : null;
  const css = String(frame?.transform ?? span.style.getPropertyValue("transform") ?? "");
  const opacity = frame?.opacity !== undefined ? Number(frame.opacity) : 1;
  if (!css || css === "none") return { transform: "", opacity };
  const [ox = "50%", oy = "50%"] = span.style.getPropertyValue("transform-origin").split(/\s+/);
  const lift = /translateY\(([-\d.]+)%\)/.exec(css);
  const scale = /scale\(([-\d.]+)(?:,\s*([-\d.]+))?\)/.exec(css);
  const x = pct(ox, "x");
  const y = pct(oy, "y");
  const ty = lift ? (parseFloat(lift[1]!) / 100) * VIEW_SPAN : 0;
  const sx = scale ? parseFloat(scale[1]!) : 1;
  const sy = scale ? parseFloat(scale[2] ?? scale[1]!) : 1;
  return { transform: `translate(${x} ${y + ty}) scale(${sx} ${sy}) translate(${-x} ${-y})`, opacity };
};

const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** The drawing at time `at`, with WAAPI runs sampled then. */
const serialize = (el: Node, resolve: (value: string) => string, at: number): string => {
  if (el.style.getPropertyValue("display") === "none") return "";
  const raw = el.tagName.toLowerCase();
  const kids = el.childNodes.map((child) => serialize(child, resolve, at)).join("");
  if (raw === "svg") return kids;
  if (raw === "span") {
    const { transform, opacity } = spanTransform(el, at);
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

// Every step the rig draws costs the engine a frame (two: the new SVG, then its raster), so the
// idle drift, which moves less than a device pixel a step, steps a few times a second instead of
// at the display rate. Blinks, poses and gestures still run at full rate.
const AMBIENT_FPS = 8;

// A mark this small runs the rig at 30 fps (its `maxFps` default), so its WAAPI runs (the working
// dots' bounce) are sampled on the same 30 fps grid. A 1.5 s bounce is then the same 45 drawings
// every cycle: each is sent once, as the tags it changes in the drawing before, and by its key
// after (`media::keep_drawing`), rather than as ~20 KB of SVG on every display frame.
const SMALL_MARK = 48;
const SMALL_STEP_MS = 1000 / 30;
/** Distinct drawings a small mark names before it starts over with new keys (under the engine's 64). */
const KEPT_DRAWINGS = 48;
let drawingSeq = 0;

/** `next` as edits to `prev`'s tags (`[index, text, …]` over `split("<")`), when that is shorter. */
const tagEdits = (prev: string, next: string): (number | string)[] | null => {
  const a = prev.split("<");
  const b = next.split("<");
  if (a.length !== b.length) return null;
  const edits: (number | string)[] = [];
  let bytes = 0;
  for (let i = 0; i < b.length; i++) {
    if (a[i] === b[i]) continue;
    edits.push(i, b[i]!);
    bytes += b[i]!.length;
    if (bytes > next.length / 2) return null;
  }
  return edits;
};

/** Whether the app is in the background, where nothing it draws is seen. */
function useDocumentHidden() {
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden");
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const update = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", update);
    update();
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return hidden;
}

/** desktop-ui's `StellaCharacter`: its rig runs unchanged on a detached DOM, and each frame it draws is handed to the engine as one SVG, set on the vector directly rather than through a render. */
export function StellaCharacter({ size, state = "idle", shape = "star", ink = "aurora", eyeColor, glow = false, paused: pausedProp = false, followPointer = false, ambientFps = AMBIENT_FPS, handleRef }: StellaCharacterProps) {
  const t = useTokens();
  const hidden = useDocumentHidden();
  const paused = pausedProp || hidden;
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
    document.createElement = ((tag: string) => {
      const el = createElement(tag) as unknown as Node;
      el.animate = fakeAnimate(el, live);
      return el;
    }) as typeof document.createElement;
    document.createElementNS = ((ns: string, tag: string) => {
      const el = createElementNS(ns, tag) as unknown as Node;
      el.animate = fakeAnimate(el, live);
      return el;
    }) as typeof document.createElementNS;
    let mark: StellaMarkHandle;
    try {
      mark = createStellaMark(host, { size, ink, glow, followPointer, visibilityGate: false, ambientMaxFps: ambientFps, ...motion.current, ...(eyeColor ? { eyeColor } : {}) });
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
    const small = size !== null && size <= SMALL_MARK;
    const born = performance.now();
    let lastStep = -1;
    const drawings = new Map<string, number>();
    let keyedFor: HostElement | null = null;
    let shown: number | undefined;
    const feed = changeFeed();
    // With the host's change feed, a frame is drawn only after the rig changed its own subtree
    // (the ambient motion steps ~16 times a second) or while a WAAPI run moves, instead of
    // serializing the whole drawing on every animation frame to find out.
    let dirty = true;
    const animating = () => {
      for (const run of live) if (moving(run)) return true;
      return false;
    };
    const draw = () => {
      raf = 0;
      const keepGoing = !motion.current.paused && (!feed || animating());
      if (keepGoing) raf = requestAnimationFrame(draw);
      if (feed && !dirty && !keepGoing) return;
      const now = performance.now();
      const step = small ? Math.floor((now - born) / SMALL_STEP_MS) : -1;
      if (feed && !dirty && small && step === lastStep) return;
      lastStep = step;
      dirty = false;
      const at = small ? born + step * SMALL_STEP_MS : now;
      const next = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX}">${serialize(root, resolve, at)}</svg>`;
      if (next === last) return;
      const prevSvg = last;
      last = next;
      const target = vector.current;
      if (!target) setSvg(next);
      else if (!small) target.set({ svg: next });
      else {
        if (keyedFor !== target) shown = undefined;
        if (keyedFor !== target || drawings.size >= KEPT_DRAWINGS) {
          drawings.clear();
          keyedFor = target;
        }
        const key = drawings.get(next);
        if (key !== undefined) target.set({ svg: undefined, svgKey: key, svgBase: undefined, svgEdits: undefined });
        else {
          const edits = shown !== undefined && prevSvg ? tagEdits(prevSvg, next) : null;
          drawings.set(next, ++drawingSeq);
          if (edits) target.set({ svg: undefined, svgKey: drawingSeq, svgBase: shown, svgEdits: edits });
          else target.set({ svg: next, svgKey: drawingSeq, svgBase: undefined, svgEdits: undefined });
        }
        shown = key ?? drawingSeq;
      }
    };
    // Drawn right after the rig's frame (a microtask), so its changes show on the same frame.
    let queued = false;
    let alive = true;
    const schedule = () => {
      if (queued || motion.current.paused) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (alive && dirty && !motion.current.paused) {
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
  }, [size, ink, glow, eyeColor, followPointer, ambientFps, handleRef]);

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
