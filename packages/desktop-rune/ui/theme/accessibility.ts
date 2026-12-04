import { useSyncExternalStore } from "react";
import type { Appearance } from "../../host/bridge";
import { GLASS_MATERIAL, type MaterialPrefs } from "./tokens";

/**
 * Liquid Glass stays enabled on all desktop hardware (including 8 GB Windows laptops),
 * respecting OS Reduce Transparency / Transparency Effects / Increase Contrast / Forced Colors.
 * Explicit `STELLA_LOW_MEMORY_WINDOWS=1` still forces solid material for benchmarking/diagnostics.
 */
const FORCE_SOLID = (() => {
  try {
    return typeof process !== "undefined" && process.env?.STELLA_LOW_MEMORY_WINDOWS === "1";
  } catch {
    return false;
  }
})();
const BASE: MaterialPrefs = FORCE_SOLID ? { solid: true, contrast: false } : GLASS_MATERIAL;

/** Apple turns Reduce Transparency on with Increase Contrast; a contrast theme flattens materials too. */
const fromAppearance = (a: Appearance): MaterialPrefs => {
  const contrast = Boolean(a.increaseContrast || a.forcedColors);
  return { solid: FORCE_SOLID || contrast || Boolean(a.reduceTransparency), contrast };
};

let prefs: MaterialPrefs = BASE;
let started = false;
const listeners = new Set<() => void>();

const set = (next: MaterialPrefs) => {
  if (next.solid === prefs.solid && next.contrast === prefs.contrast) return;
  prefs = next.solid || next.contrast ? next : GLASS_MATERIAL;
  for (const listener of listeners) listener();
};

const start = () => {
  if (started) return;
  if (typeof stella === "undefined") return;
  started = true;
  stella.on("appearance", (e) => set(fromAppearance(e)));
  void stella.engine.appearance.get().then((a) => set(fromAppearance(a))).catch(() => {});
};

const subscribe = (listener: () => void) => {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const read = () => prefs;

/** The system's Reduce Transparency and contrast settings, as the engine's `appearance` event reports them, and low-power hardware. */
export const useMaterialPrefs = (): MaterialPrefs => useSyncExternalStore(subscribe, read, read);
