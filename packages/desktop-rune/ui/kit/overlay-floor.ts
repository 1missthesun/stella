import { createContext, useContext } from "react";

/**
 * The raise of the overlay a node is drawn in (0 in the window itself). An overlay opened inside
 * another (a menu in a dialog, a confirm dialog from a popover) draws above it, whatever their
 * places in `layer`, so a dialog's scrim covers the popover it came from and a dialog's menus stay on top.
 */
export const OverlayFloor = createContext(0);

/** Where an overlay of kind `base` (a `layer` value) draws: its own layer, or above the overlay it sits in. */
export function useOverlayRaise(base: number): number {
  return Math.max(base, useContext(OverlayFloor) + 2);
}
