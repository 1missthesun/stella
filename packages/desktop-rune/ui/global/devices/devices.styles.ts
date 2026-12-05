import { mixOklch, sheet, look, fontSize, radius, font } from "../../theme";

export const useDevicesStyles = sheet((c) => ({
  shortBlock: { align: "center", gap: 4 },
  shortCode: { ...look(fontSize["4xl"], 600), mono: true, tracking: 3, color: c.textStrong, textAlign: "center" },
  offlineBlock: { gap: 6 },
  quietLink: { selfAlign: "center", pad: 2, radius: radius.sm, cursor: "pointer", focusRing: { width: 2, offset: 1, color: c.interactive } },
  quietLinkText: { ...look(fontSize.sm, font.sansWeight), color: c.textWeak, underline: true },
  sectionLabel: { ...look(fontSize.sm, 600), color: c.textWeak },
  nearbyList: { gap: 2 },
  nearbyRow: { align: "center", gap: 12, py: 8, minW: 0 },
  nearbyName: { ...look(fontSize.md, font.sansWeight), grow: 1, shrink: true, minW: 0, color: c.textStrong, truncate: true, nowrap: true },
  nearbyEmpty: { ...look(fontSize.sm, font.sansWeight, { lh: 1.5 }), color: c.textWeak },
  digitsInput: { ...look(fontSize["3xl"], font.sansWeight), py: 12, px: 14, w: "full", radius: radius.lg, border: c.borderWeak, fill: mixOklch(c.textStrong, 3, "transparent"), color: c.textStrong, mono: true, tracking: 6, textAlign: "center", focusBorder: c.borderStrong },
  confirmDigits: { ...look(fontSize["4xl"], 600), mono: true, tracking: 4, color: c.textStrong, textAlign: "center" },
}));
