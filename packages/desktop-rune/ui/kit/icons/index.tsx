import type { ReactNode } from "react";
import type { Loop } from "../../../host/rune-jsx/props";
import { steppedLoop } from "../stella-mark/tracks";
import type { IconData } from "./catalog.gen";

export * as Icons from "./catalog.gen";
export type { IconData } from "./catalog.gen";

const strokeCache = new Map<string, IconData>();

/** The same icon drawn with another root stroke width (desktop-ui's `strokeWidth` prop). */
export function withStroke(icon: IconData, width: number): IconData {
  const key = `${icon.name}@${width}`;
  let hit = strokeCache.get(key);
  if (!hit) {
    hit = { ...icon, name: key, body: icon.body.replace(/^(<g[^>]*?)stroke-width="[^"]*"/, `$1stroke-width="${width}"`) };
    strokeCache.set(key, hit);
  }
  return hit;
}

export type IconProps = {
  icon: IconData;
  size?: number;
  color?: string;
  strokeWidth?: number;
  spin?: number;
  id?: string;
  title?: string;
  opacity?: number;
  /** Its colour while its nearest hover group is hovered. */
  hoverColor?: string;
};

/** How far a spinner's edge may move between frames, in points. */
const SPIN_STEP_PT = 1.25;
/** Frames a second a spinner may ask for at most, and at least (so a big slow one still turns evenly). */
const SPIN_MAX_HZ = 30;
const SPIN_MIN_HZ = 12;

const spinCache = new Map<string, Loop | null>();

/**
 * A turn every `period` seconds as a stepped engine sequence: one held angle per step, each step
 * moving the icon's edge about `SPIN_STEP_PT`. A smooth spin asked for a frame at the display's
 * own rate (240 a second on a 240 Hz screen) to turn a 12 pt icon by a tenth of a point, and every
 * running row of the activity board and menu has one. Spinners mounted together keep one clock,
 * so their steps land on the same frames. Kept per (period, size): the engine keeps every distinct
 * sequence it is sent.
 */
export function spinLoop(period: number, size: number): Loop | null {
  const key = `${period}:${size}`;
  if (spinCache.has(key)) return spinCache.get(key) ?? null;
  const ideal = Math.ceil((Math.PI * size) / SPIN_STEP_PT);
  const steps = Math.max(4, Math.min(Math.max(ideal, Math.round(period * SPIN_MIN_HZ)), Math.round(period * SPIN_MAX_HZ)));
  const turn = Array.from({ length: steps }, (_, i) => ({ rotate: (i / steps) * Math.PI * 2 }));
  const loop = steppedLoop(turn, (period * 1000) / steps, { repeat: true, origin: [0.5, 0.5] });
  spinCache.set(key, loop);
  return loop;
}

/** `children` (an icon `size` points square) turning once every `spin` seconds; as is without `spin`. */
export function Spinning({ spin, size, children }: { spin?: number; size: number; children: ReactNode }) {
  const loop = spin ? spinLoop(spin, size) : null;
  if (!loop) return <>{children}</>;
  return (
    <box w={size} h={size} shrink={false} loop={loop} inert>
      {children}
    </box>
  );
}

/** A catalog icon drawn by the engine, tinted with `color` (currentColor) unless it names its own colours. */
export function Icon({ icon, size = 16, color, strokeWidth, spin, id, title, opacity, hoverColor }: IconProps) {
  const data = strokeWidth === undefined ? icon : withStroke(icon, strokeWidth);
  return (
    <Spinning spin={spin} size={size}>
      <icon id={id} svg={data.body} name={data.name} view={data.view} size={size} color={color ?? icon.color} hoverColor={hoverColor} title={title} opacity={opacity} />
    </Spinning>
  );
}
