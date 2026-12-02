// screen: Electron's API is synchronous, the engine's is not, so displays and the cursor are
// cached and refreshed from the engine (at boot, on display events, and after each read).

import { EventEmitter } from "node:events";
import { engine, onEngine, type EngineDisplay } from "./engine";
import { attachHostScopeToEmitter, runAsKernel } from "../kernel/host-scope";

type Point = { x: number; y: number };

const fallbackDisplay = (): EngineDisplay => {
  const width = Number(process.env.STELLA_RUNE_SCREEN_W ?? 1920);
  const height = Number(process.env.STELLA_RUNE_SCREEN_H ?? 1080);
  return { id: 1, label: "Display", primary: true, bounds: { x: 0, y: 0, width, height }, workArea: { x: 0, y: 0, width, height }, scaleFactor: 1 };
};

const complete = (d: EngineDisplay) => ({
  rotation: 0,
  internal: false,
  colorDepth: 24,
  detected: true,
  label: "",
  ...d,
  size: { width: d.bounds.width, height: d.bounds.height },
});

export type Display = ReturnType<typeof complete>;

let displays: Display[] = [complete(fallbackDisplay())];
let cursor: Point = { x: 0, y: 0 };
let refreshing: Promise<void> | null = null;

const sameDisplays = (a: Display[], b: Display[]) => JSON.stringify(a) === JSON.stringify(b);

/** The system's primary display: the engine flags it, and its list order isn't the primary first. */
const primary = (): Display => displays.find((d) => d.primary) ?? displays[0]!;

/** Physical rect (Windows desktop pixels) of a display, derived from DIP when the engine sent none. */
const physicalOf = (d: Display) => {
  if (d.physical) return d.physical;
  const k = d.scaleFactor || 1;
  return { x: d.bounds.x * k, y: d.bounds.y * k, width: d.bounds.width * k, height: d.bounds.height * k };
};

const distanceSq = (r: { x: number; y: number; width: number; height: number }, p: Point) => {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height));
  return dx * dx + dy * dy;
};

class Screen extends EventEmitter {
  constructor() { super(); this.setMaxListeners(0); attachHostScopeToEmitter(this); }
  getPrimaryDisplay(): Display { void refreshDisplays(); return primary(); }
  getAllDisplays(): Display[] { void refreshDisplays(); return [...displays]; }
  getCursorScreenPoint(): Point { void refreshCursor(); return { ...cursor }; }
  getDisplayNearestPoint(point: Point): Display {
    let best = primary();
    let bestDistance = Infinity;
    for (const d of displays) {
      const distance = distanceSq(d.bounds, point);
      if (distance < bestDistance) { best = d; bestDistance = distance; }
    }
    return best;
  }
  getDisplayMatching(rect: { x: number; y: number; width: number; height: number }): Display {
    let best = primary();
    let bestArea = -1;
    for (const d of displays) {
      const w = Math.min(rect.x + rect.width, d.bounds.x + d.bounds.width) - Math.max(rect.x, d.bounds.x);
      const h = Math.min(rect.y + rect.height, d.bounds.y + d.bounds.height) - Math.max(rect.y, d.bounds.y);
      const area = Math.max(0, w) * Math.max(0, h);
      if (area > bestArea) { best = d; bestArea = area; }
    }
    return bestArea > 0 ? best : this.getDisplayNearestPoint({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  }
  /** Windows: a physical desktop-pixel point to DIP, as Electron does: find the display by its
   *  physical rect, then scale the offset from its physical origin onto its DIP origin. Monitors
   *  with different scales make the physical and DIP layouts differ, so neither the display nor
   *  the result can come from dividing the whole point by one scale. */
  screenToDipPoint(point: Point): Point {
    let best = primary();
    let bestDistance = Infinity;
    for (const d of displays) {
      const distance = distanceSq(physicalOf(d), point);
      if (distance < bestDistance) { best = d; bestDistance = distance; }
    }
    const scale = best.scaleFactor || 1;
    const phys = physicalOf(best);
    return { x: best.bounds.x + (point.x - phys.x) / scale, y: best.bounds.y + (point.y - phys.y) / scale };
  }
}

export const screen = new Screen();

export function primaryDisplaySync(): Display {
  return primary();
}

export async function refreshDisplays(): Promise<void> {
  const e = engine();
  if (!e || refreshing) return refreshing ?? undefined;
  refreshing = (async () => {
    try {
      const next = (await e.screen.displays()).map(complete);
      if (next.length === 0 || sameDisplays(next, displays)) return;
      const before = new Map(displays.map((d) => [d.id, d]));
      const after = new Map(next.map((d) => [d.id, d]));
      displays = next;
      for (const d of next) {
        const old = before.get(d.id);
        if (!old) screen.emit("display-added", {}, d);
        else if (JSON.stringify(old) !== JSON.stringify(d)) screen.emit("display-metrics-changed", {}, d, ["bounds", "workArea", "scaleFactor"]);
      }
      for (const d of before.values()) if (!after.has(d.id)) screen.emit("display-removed", {}, d);
    } catch {
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

let cursorPending = false;
async function refreshCursor() {
  const e = engine();
  if (!e || cursorPending) return;
  cursorPending = true;
  try { cursor = await e.screen.cursorPoint(); } catch {} finally { cursorPending = false; }
}

/** Reads the cursor from the engine now (for callers that can wait). */
export async function cursorPoint(): Promise<Point> {
  await refreshCursor();
  return { ...cursor };
}

runAsKernel(() => {
  onEngine("display", () => { void refreshDisplays(); });
});
