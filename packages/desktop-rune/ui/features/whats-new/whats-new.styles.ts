import { font, fontSize, mixOklch, sheet } from "../../theme";

/** A release demo's corner radius (the frame and the page inside it). */
export const DEMO_RADIUS = 14;
export const DETAIL_WIDTH = 600;
export const RAIL_WIDTH = 252;
export const DETAIL_PADDING = 48;

export const useWhatsNew = sheet((c, t) => ({
  whatsNewDialog: { align: "stretch", h: "full", clip: 24 },
  whatsNewDialogClose: { absolute: { top: 14, right: 14 }, raise: true },
  whatsNew: { grow: 1, shrink: true, minH: 0, w: "full" },
  whatsNewRail: { w: RAIL_WIDTH, minH: 0, border: c.borderWeak, borderSides: [0, 1, 0, 0], fill: mixOklch(c.foreground, 2.5, "transparent") },
  whatsNewTitle: { pt: 20, pb: 12, px: 20, family: font.display, size: fontSize.lg, weight: 600, em: -0.02, lh: 1.3, color: c.textStrong, grow: 0 },
  whatsNewList: { grow: 1, shrink: true, minH: 0, gap: 2, pb: 12, px: 10, scrollY: true },
  whatsNewItem: { py: 8, px: 10, gap: 2, w: "full", radius: 8, color: c.textBase, textAlign: "start", hover: mixOklch(c.foreground, 5, "transparent"), hoverColor: c.textStrong, focusRing: { width: 2, offset: 0, color: mixOklch(c.ring, 50, "transparent"), radius: 8 } },
  whatsNewItemActive: { fill: c.selectFill, color: c.selectText, hover: c.selectFill },
  whatsNewItemTitle: { size: fontSize.base, weight: 500, lh: 1.35, maxLines: 1, truncate: true },
  whatsNewItemDate: { size: fontSize.sm, lh: 1.35, color: c.textWeak, maxLines: 2, truncate: true },
  whatsNewItemDateActive: { color: mixOklch(c.selectText, 62, "transparent") },
  // The chosen day: its releases together, newest first, a short hairline between them.
  whatsNewPane: { grow: 1, shrink: true, minW: 0, minH: 0, pt: 44, pb: 40, px: DETAIL_PADDING, scrollY: true },
  whatsNewDetail: { maxW: DETAIL_WIDTH, w: "full" },
  whatsNewDayTitle: { mb: 26, family: font.display, size: fontSize["2xl"], weight: 600, em: -0.03, lh: 1.2, color: c.textStrong, role: "heading", balance: true },
  whatsNewDivider: { w: 72, h: 1, my: 30, fill: c.borderWeak },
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
