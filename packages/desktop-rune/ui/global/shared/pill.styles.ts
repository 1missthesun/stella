import { createContext } from "react";
import { mix, mixOklch, sheet } from "../../theme";

/**
 * desktop-ui's `.pill-btn` as the kit Button's look (secondary, small): a 24 tall full pill on the
 * quiet neutral fill, 12/600 strong text; `--primary` the interactive fill, `--danger` quiet until
 * hover turns it red, `--active` the hover fill held. For the few `Press` callers that style a pill
 * themselves; a Button with the `pill-btn` class draws the kit Button directly.
 */
const usePillSheet = sheet((c) => ({
  pillBtn: { family: "sans", px: 10, align: "center", justify: "center", h: 24, minH: 24, minW: 24, fill: c.buttonSecondaryBase, radius: 9999, color: c.textStrong, size: 12, weight: 600, em: -0.005, nowrap: true, motion: { dur: 0.15 }, hover: c.buttonSecondaryHover, press: mix(c.foreground, 13, c.card), pressScale: 0.98 },
  pillBtnDisabled: { opacity: 0.45, hover: undefined, press: undefined, pressScale: undefined },
  pillBtnLg: { h: 32, minH: 32, px: 14, size: 13, em: -0.01 },
  pillBtnActive: { fill: c.buttonSecondaryHover, hover: c.buttonSecondaryHover },
  pillBtnPrimary: { fill: c.interactive, color: c.interactiveForeground, hover: mix(c.foreground, 10, c.interactive), hoverColor: c.interactiveForeground, press: mix(c.foreground, 16, c.interactive) },
  pillBtnDanger: { hoverColor: c.destructive, hover: mixOklch(c.destructive, 10, c.buttonSecondaryBase), press: mixOklch(c.destructive, 15, c.buttonSecondaryBase) },
  pillBtnAfterPill: { ml: 0 },
}));

/** Inside `.settings-screen` (not its dialogs and popovers). Pills look the same everywhere now; kept for the screens that still mark it. */
export const SettingsScreenScope = createContext(false);

export const usePill = () => usePillSheet();