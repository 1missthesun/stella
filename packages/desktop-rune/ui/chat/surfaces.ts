
import type { Effect } from "../../host/rune-jsx/props";
import { legibleGlass, type Material } from "../kit/legible-glass";
import { onPhone } from "../shell/phone";
import { lookMaterial } from "../looks/seams";
import { legibleGlass } from "../kit/legible-glass";
import { derive, mixOklch, type Gradient, type Shadow, type Tokens } from "../theme";

const highlight = (t: Tokens): Shadow => ({ x: 0, y: 1, blur: 0, spread: 0, color: t.c.panelSurfaceHighlight, inset: true });

/** `--panel-surface-*`: the translucent panel gradient, its border and the inset top highlight. */
export const panelSurface = (t: Tokens) =>
  derive(t, "chat:panel-surface", (k) =>
    lookMaterial(k, "panel", {
      gradient: k.gradient.panel,
      border: k.c.panelSurfaceBorder,
      hoverBorder: k.c.panelSurfaceBorderHover,
      shadows: [highlight(k)],
    }),
  );

/**
 * A card that floats over the chat above the composer and holds text and controls (a question, a
 * secure-input request, the computer notice). The chat scrolls under it, so it is Apple's alert
 * material: legible glass under the dialog's dense veil (opaque, the veil's colour, under Reduce
 * Transparency), lifted by a small shadow, so messages never read through its text. Glass appears
 * by scaling: faded, it would see no backdrop and flash a grey slab.
 */
export const floatingCard = (t: Tokens) =>
  derive(t, "chat:floating-card", (k) => ({
    ...legibleGlass(k, k.shadow.md, k.dark ? 0.86 : 0.88),
    enter: { scale: 0.96, y: 6, dur: 0.2, bounce: 0 } satisfies Effect,
  }));

/**
 * A card that floats over the chat above the composer and holds text and controls (a question,
 * a secure-input request, a saved-logins request). The desktop draws it on the translucent panel
 * surface over its own pane. On the phone the chat scrolls under it, where that surface let the
 * messages show through the text, so it is Apple's alert material instead: legible glass under
 * the dialog's dense veil (opaque, the veil's colour, under Reduce Transparency), lifted by a
 * small shadow. Glass appears by scaling: faded, it would see no backdrop and flash a grey slab.
 */
export const floatingCard = (t: Tokens) =>
  derive(t, "chat:floating-card", (k): Material & { gradient?: Gradient; enter: Effect } => {
    const enter: Effect = { opacity: 0, y: 6, dur: 0.2, bounce: 0 };
    if (!onPhone()) {
      const surface = panelSurface(k);
      return { gradient: surface.gradient, border: surface.border, shadows: [...k.shadow.sm, ...surface.shadows], enter };
    }
    return { ...legibleGlass(k, k.shadow.md, k.dark ? 0.86 : 0.88), enter: { scale: 0.96, y: 6, dur: 0.2, bounce: 0 } };
  });

/** A floating preview card (`.event-window-preview-card` and friends): panel surface over the background, overlay shadow. */
export const previewCard = (t: Tokens) =>
  derive(t, "chat:preview-card", (k) =>
    lookMaterial(k, "previewCard", {
      fill: k.c.background,
      gradient: k.gradient.panel,
      border: k.c.panelSurfaceBorder,
      shadows: [...k.shadow.overlay, highlight(k)],
    }),
  );

/** `.context-pill` / `.event-context-chip`: primary-tinted pill colours, resting and hovered. */
export const pillColors = (t: Tokens) =>
  derive(t, "chat:pill", (k) =>
    lookMaterial(k, "pill", {
      text: mixOklch(k.c.textStrong, 80, k.c.primary),
      icon: mixOklch(k.c.primary, 70, k.c.foreground),
      border: mixOklch(k.c.primary, 22, k.c.border),
      fill: mixOklch(k.c.primary, 10, k.c.card),
      hoverBorder: mixOklch(k.c.primary, 38, k.c.border),
      hoverFill: mixOklch(k.c.primary, 16, k.c.card),
    }),
  );
