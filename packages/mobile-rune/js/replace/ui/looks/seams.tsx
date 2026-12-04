import { createElement, useState } from "react";
import type { BoxProps } from "../../../../../desktop-rune/ui/rune";
import type { Tokens } from "../../../../../desktop-rune/ui/theme/tokens";
import type { LookDefinition, MaterialSlot, SurfaceAbout, SurfaceSlot } from "../../../../../desktop-rune/ui/looks/types";

/** The phone does not ship desktop Looks; always returns null (Stella's own surface). */
export const useLook = (): LookDefinition | null => null;

type SurfaceOwnProps = {
  slot: SurfaceSlot;
  as?: "col" | "row" | "box";
  variant?: string;
  about?: SurfaceAbout;
};

export function Surface({ slot: _slot, as = "box", variant: _variant, about: _about, children, ...props }: SurfaceOwnProps & BoxProps) {
  return createElement(as, props, children);
}

export function lookMaterial<M>(_t: Tokens, _slot: MaterialSlot, base: M): M {
  return base;
}

export const useSceneLive = (): boolean => false;
export const wakeScene = (): void => {};
export const useSceneIdle = (): boolean => false;
export function useSceneTick(_tick: (now: number, dt: number) => void, _opts?: { fps?: number; idleFps?: number }): void {}
export function useSceneEvery<T>(_ms: number, read: () => T): T {
  return useState(read)[0];
}
export function useLookText<T extends Record<string, string>>(table: { en: T } & Partial<Record<string, Partial<T>>>): T {
  return table.en;
}
