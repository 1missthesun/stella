import type { BoxProps } from "../../../host/rune-jsx/props";
import type { ReactNode } from "react";
import type { Loop } from "../../../host/rune-jsx/props";
import { STATUS_STEP_MS, steppedLoop } from "../stella-mark/tracks";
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

const spinCache = new Map<number, Loop | null>();

/**
 * A turn about every `period` seconds as a stepped engine sequence: one held angle per
 * `STATUS_STEP_MS` step, the beat Stella's mark and shimmering labels step on too. A smooth spin asked for a frame at the display's own rate (240 a second on a 240 Hz
 * screen) to turn a 12 pt icon by a tenth of a point, and every running row of the activity board
 * and menu has one. Every spinner steps on the same beat, so their steps land on the same frames.
 * Kept per period: the engine keeps every distinct sequence it is sent.
 */
export function spinLoop(period: number): Loop | null {
  const key = period;
  if (spinCache.has(key)) return spinCache.get(key) ?? null;
  const steps = Math.max(4, Math.round((period * 1000) / STATUS_STEP_MS));
  const turn = Array.from({ length: steps }, (_, i) => ({ rotate: (i / steps) * Math.PI * 2 }));
  const loop = steppedLoop(turn, STATUS_STEP_MS, { repeat: true, origin: [0.5, 0.5] });
  spinCache.set(key, loop);
  return loop;
}

/** `children` (an icon `size` points square) turning once every `spin` seconds; as is without `spin`. */
export function Spinning({ spin, size, children }: { spin?: number; size: number; children: ReactNode }) {
  const loop = spin ? spinLoop(spin) : null;
  if (!loop) return <>{children}</>;
  return (
    <box w={size} h={size} shrink={false} loop={loop} inert>
      {children}
    </box>
  );
}

/** A catalog icon drawn by the engine, tinted with `color` (currentColor) unless it names its own colours. */
export function Icon({ icon, size = 16, color, strokeWidth, spin, id, title, opacity, hoverColor, absolute, stage, motion, hoverColor }: IconProps) {
  const data = strokeWidth === undefined ? icon : withStroke(icon, strokeWidth);
  return (
    <Spinning spin={spin} size={size}>
      <icon id={id} svg={data.body} name={data.name} view={data.view} size={size} color={color ?? icon.color} hoverColor={hoverColor} title={title} opacity={opacity} />
    </Spinning>
  );
}
