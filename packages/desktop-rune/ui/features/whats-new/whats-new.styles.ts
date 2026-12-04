import { font, fontSize, mixOklch, sheet } from "../../theme";

/** A release demo's corner radius (the frame and the page inside it). */
export const DEMO_RADIUS = 14;
export const DETAIL_WIDTH = 640;
export const DETAIL_PADDING = 48;

export const useWhatsNew = sheet((c, t) => ({
  whatsNewDialog: { align: "stretch", h: "full", clip: 24 },
  whatsNewDialogClose: { absolute: { top: 14, right: 14 }, raise: true },
  // One scroll: every day's releases under its date, in a centred reading column.
  whatsNewPane: { grow: 1, shrink: true, minH: 0, w: "full", align: "center", pt: 40, pb: 56, px: DETAIL_PADDING, scrollY: true },
  whatsNewColumn: { maxW: DETAIL_WIDTH, w: "full" },
  whatsNewTitle: { mb: 32, family: font.display, size: fontSize["3xl"], weight: 600, em: -0.03, lh: 1.2, color: c.textStrong, grow: 0 },
  whatsNewDay: { w: "full", gap: 22 },
  whatsNewDayAfter: { mt: 40, pt: 32, border: c.borderWeak, borderSides: [1, 0, 0, 0] },
  whatsNewDayTitle: { family: font.display, size: fontSize["2xl"], weight: 600, em: -0.03, lh: 1.2, color: c.textStrong, role: "heading" },
  whatsNewDayReleases: { gap: 34 },
  whatsNewRelease: { gap: 0 },
  whatsNewReleaseTime: { mb: 4, size: fontSize.sm, color: c.textWeak },
  whatsNewReleaseTitle: { mb: 14, size: fontSize.lg, weight: 600, em: -0.01, lh: 1.35, color: c.textStrong, role: "heading", balance: true },
  // A release demo: 16:10, the page's own background behind it while it loads.
  whatsNewDemo: { w: "full", aspect: 16 / 10, mb: 26, radius: DEMO_RADIUS, clip: DEMO_RADIUS, fill: t.dark ? "#1c1c1e" : "#ffffff", border: c.borderWeak },
  whatsNewNotesHighlights: { gap: 14 },
  whatsNewNotesMore: { gap: 9 },
  whatsNewNote: { pl: 18, w: "full" },
  whatsNewNoteHighlightText: { size: fontSize.md, lh: 1.55, color: c.textStrong, w: "full" },
  whatsNewNoteMoreText: { size: fontSize.base, lh: 1.55, color: c.textBase, w: "full" },
  whatsNewDotHighlight: { absolute: { left: 2, top: Math.round(fontSize.md * 0.62) }, w: 5, h: 5, radius: 999, fill: c.textWeak },
  whatsNewDotMore: { absolute: { left: 2, top: Math.round(fontSize.base * 0.68) }, w: 4, h: 4, radius: 999, fill: c.textWeak, opacity: 0.7 },
  whatsNewMore: { mt: 12, w: "full" },
  whatsNewMoreToggle: { selfAlign: "start", align: "center", gap: 6, py: 4, px: 6, ml: -6, radius: 6, hover: mixOklch(c.foreground, 5, "transparent"), focusRing: { width: 2, offset: 0, color: mixOklch(c.ring, 50, "transparent"), radius: 6 } },
  whatsNewMoreTitle: { size: fontSize.sm, weight: 600, color: c.textBase },
  whatsNewMoreCount: { size: fontSize.sm, color: c.textWeak },
  whatsNewProduct: { weight: 600, color: c.textStrong },
}));
