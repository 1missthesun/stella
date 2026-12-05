import { alpha } from "./color";

/**
 * Colours that stay the same in every theme and mode: ink and shades drawn over photos, video and
 * screenshots (which have their own colours, not the theme's), and a clear fill for windows and frames.
 */
export const fixed = {
  clear: "#00000000",
  white: "#ffffff",
  black: "#000000",
  /** The unread badge drawn on the Windows taskbar icon (outside the window, so not themed). */
  badge: "#e5484d",
  /** Black at `a` (0–1): a shade over media. */
  shade: (a: number) => alpha("#000000", a),
  /** White at `a` (0–1): ink over media. */
  light: (a: number) => alpha("#ffffff", a),
} as const;
