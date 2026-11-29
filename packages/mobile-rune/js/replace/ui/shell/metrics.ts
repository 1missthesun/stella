// The phone's shell metrics, in place of desktop-rune/ui/shell/metrics.ts.
/** The desktop top bar's height; the phone draws its own (PHONE_TOPBAR_H). */
export const SHELL_TOPBAR_HEIGHT = 38;
/** packages/mobile's TOP_BAR_BAR_HEIGHT: the bar under the status bar; its 44 pt buttons sit on its bottom edge. */
export const PHONE_TOPBAR_H = 42;
/** `--shell-topbar-panel-controls-width`. */
export const SHELL_TOPBAR_PANEL_CONTROLS_WIDTH = 76;
/** packages/mobile ChatPane: the list starts 84 pt under its 42 pt top bar (LIST_TOP_GAP). */
export const CHAT_TOP_PAD = PHONE_TOPBAR_H + 84;
