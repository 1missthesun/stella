import { useEffect, useLayoutEffect, useReducer, useRef, type MutableRefObject, type ReactNode } from "react";
import type { StellaCharacterShape, StellaCharacterState } from "@/ui/stella-character/rig-model";
import { SPARKLE_PATH } from "@/ui/stella-character/shapes";
import { GLOW_STOPS } from "./stella-mark/art";
import { MarkDirector } from "./stella-mark/director";
import type { MarkNode, MarkScene } from "./stella-mark/scene";
import type { Pose } from "./stella-mark/tracks";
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

export type StellaMarkHandle = {
  readonly state: StellaCharacterState;
  setState(state: StellaCharacterState): void;
  readonly shape: StellaCharacterShape;
  setShape(shape: StellaCharacterShape): void;
  setGaze(p: { x: number; y: number } | null): void;
  sparkle(count?: number): void;
  pause(): void;
  resume(): void;
};

/** The sparkle (drawn in -1..1) moved into a 2×2 viewBox. */
const SPARK_D = SPARKLE_PATH.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_m, x: string, y: string) => `${(Number(x) + 1).toFixed(3)} ${(Number(y) + 1).toFixed(3)}`);

const hexAlpha = (o: number) => Math.round(o * 255).toString(16).padStart(2, "0");
const GLOW = GLOW_STOPS.map(([color, opacity, offset]) => [offset, `${color}${hexAlpha(opacity)}`] as [number, string]);

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const resolveVar = (value: string, vars: Record<string, string>) =>
  value.replace(/var\((--[\w-]+)(?:,\s*([^)]+))?\)/g, (_m, name: string, fallback?: string) => vars[name] ?? fallback?.trim() ?? "#000");

const still = (p: Pose) => ({ x: p.x, y: p.y, scale: p.scale, rotate: p.rotate, opacity: p.opacity });

function renderNode(node: MarkNode, scene: MarkScene, px: number): ReactNode {
  switch (node.kind) {
    case "eyes": {
      const eyes = scene.eyes?.(node.scale);
      return eyes ? renderNode(eyes, scene, px) : null;
    }
    case "levels":
      return node.levels.map((level) => (
        <box key={level.key} absolute={{ left: 0, top: 0 }} w={px} h={px} enter="none" exit="none" {...(level.loop ? { loop: level.loop } : still(level.still))}>
          {renderNode(level.child, scene, px)}
        </box>
      ));
    case "group":
      return (
        <box key={node.key} absolute={{ left: 0, top: 0 }} w={px} h={px} origin={node.origin} enter="none" exit="none" {...(node.loop ? { loop: node.loop } : still(node.still))}>
          {node.children.map((child) => renderNode(child, scene, px))}
        </box>
      );
    case "flip":
      return (
        <box key={node.key} absolute={{ left: node.x, top: node.y }} w={node.layout.cellW} h={node.layout.cellH} clip={0} enter="none" exit="none">
          <vector absolute={{ left: 0, top: 0 }} w={node.layout.w} h={node.layout.h} svg={node.svg} enter="none" exit="none" {...(node.loop ? { loop: node.loop } : still(node.still))} />
        </box>
      );
    case "image":
      return <vector key={node.key} absolute={{ left: node.x, top: node.y }} w={node.w} h={node.h} svg={node.svg} enter="none" exit="none" />;
    case "glow":
      return (
        <box
          key={node.key}
          absolute={{ left: node.x, top: node.y }}
          w={node.d}
          h={node.d}
          radius={node.d / 2}
          radial={{ radius: node.d / 2, stops: GLOW }}
          enter="none"
          exit="none"
          {...(node.loop ? { loop: node.loop } : still({ ...node.still, opacity: node.opacity }))}
        />
      );
    case "spark":
      return (
        <vector
          key={node.key}
          absolute={{ left: node.x, top: node.y }}
          w={node.d}
          h={node.d}
          viewBox={[2, 2]}
          paths={[{ d: SPARK_D, fill: node.color }]}
          enter="none"
          exit="none"
          {...(node.loop ? { loop: node.loop } : still(node.still))}
        />
      );
  }
}

/**
 * The Stella mark drawn by the engine: the rig's motion is laid out ahead as static drawings and
 * short sheets, and engine loops play them, so nothing is redrawn on the host while it moves.
 */
export function StellaCharacter({ size, state = "idle", shape = "star", ink = "aurora", eyeColor, glow = false, paused = false, handleRef }: StellaCharacterProps) {
  const t = useTokens();
  const px = size ?? 22;
  const eye = resolveVar(eyeColor ?? "var(--stella-mark-bg, #101014)", t.vars);
  const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
  const key = `${px}|${ink}|${glow}|${eye}|${dpr}`;
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const live = useRef<{ key: string; director: MarkDirector } | null>(null);
  const wanted = useRef({ state, shape, paused });
  wanted.current = { state, shape, paused };
  if (!live.current || live.current.key !== key) {
    live.current = { key, director: new MarkDirector({ size: px, ink, eye, glow, dpr }, state, shape, paused, reducedMotion()) };
  }
  const director = live.current.director;

  useLayoutEffect(() => {
    director.start(bump);
    const w = wanted.current;
    director.setState(w.state);
    director.setShape(w.shape);
    if (w.paused) director.pause();
    else director.resume();
    return () => director.dispose();
  }, [director]);

  useEffect(() => {
    director.setState(state);
  }, [director, state]);

  useEffect(() => {
    director.setShape(shape);
  }, [director, shape]);

  useEffect(() => {
    if (paused) director.pause();
    else director.resume();
  }, [director, paused]);

  useEffect(() => {
    if (!handleRef) return;
    const handle: StellaMarkHandle = {
      get state() {
        return director.state;
      },
      setState: (s) => director.setState(s),
      get shape() {
        return director.shape;
      },
      setShape: (s) => director.setShape(s),
      setGaze: () => {},
      sparkle: (n) => director.sparkle(n),
      pause: () => director.pause(),
      resume: () => director.resume(),
    };
    handleRef.current = handle;
    return () => {
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [director, handleRef]);

  const scene = director.scene;
  return (
    <box w={px} h={px} shrink={false} inert>
      {scene.layers.map((node) => renderNode(node, scene, px))}
      {scene.burst ? renderNode(scene.burst, scene, px) : null}
    </box>
  );
}
