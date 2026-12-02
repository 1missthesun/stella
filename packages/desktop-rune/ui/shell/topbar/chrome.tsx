import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { AppModeScope, layer, mixOklch, radius, derive, type Tokens, useTokens } from "../../theme";
import { menuGlass, POPOVER_GLASS_RADIUS } from "../../kit/menu-glass";
import { MenuCloseProvider } from "./menu-close";
import { notePhoneMoment } from "../phone";
import { DismissLayer } from "../../kit/dismiss-layer";
import { withStroke, type IconData } from "../../kit";

/** Colours of top-bar capsule controls: muted at rest, concentric pill fills on hover/active. */
export function topbarLook(t: Tokens) {
  return derive(t, "topbar:controls", (t) => ({
    rest: t.c.textBase,
    strong: t.c.textStrong,
    hover: mixOklch(t.c.foreground, t.dark ? 8 : 5.5, "transparent"),
    open: mixOklch(t.c.foreground, t.dark ? 13 : 9.5, "transparent"),
    iconHover: mixOklch(t.c.foreground, 8, "transparent"),
  }));
}

type TopbarButtonProps = {
  id: string;
  label: string;
  title?: string;
  active?: boolean;
  icon?: boolean;
  roomy?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  onHover?: (inside: boolean) => void;
  children: (color: string) => ReactNode;
};

/** Concentric pill button inside the 32pt (`radius: 16`) top-bar capsules: 26pt tall, 3pt inset, `radius: 13`. */
export function TopbarButton({ id, label, title, active = false, icon = true, roomy = false, disabled, onPress, onHover, children }: TopbarButtonProps) {
  const t = useTokens();
  const l = topbarLook(t);
  return (
    <row
      id={id}
      role="button"
      label={label}
      title={title}
      titleSide="bottom"
      focusable={!disabled}
      disabled={disabled}
      noWindowDrag
      h={26}
      w={icon ? (roomy ? 34 : 26) : undefined}
      px={icon ? 0 : 10}
      gap={6}
      align="center"
      justify="center"
      radius={13}
      fill={active ? l.open : undefined}
      hover={active ? l.open : l.hover}
      hoverGroup
      focusRing={{ width: 2, offset: 0, color: t.c.ring, radius: 13 }}
      motion={{ dur: 0.12 }}
      onPress={disabled ? undefined : onPress}
      onHover={onHover}
    >
      {children(active ? l.strong : l.rest)}
    </row>
  );
}

export type PanelProps = {
  id: string;
  anchor: string;
  open: boolean;
  onClose: () => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  gap?: number;
  w?: number;
  h?: number;
  maxH?: number;
  label?: string;
  onHover?: (inside: boolean) => void;
  modal?: boolean;
  /** Focus the panel itself on open rather than its first control (desktop-ui's `onOpenAutoFocus` focusing the content). */
  focusSelf?: boolean;
  /** Unified replace-morph (`morphUnified: true`): standalone single button transforms in place into the panel. */
  replace?: boolean;
  radius?: number;
  children: ReactNode;
};

/** True while an enclosing `<Panel>` is running its opening morph animation (~320 ms). */
const PanelOpeningContext = createContext(false);
export const usePanelOpening = (): boolean => useContext(PanelOpeningContext);

/** desktop-ui's `PopoverContent` as Liquid Glass (`menuGlass`), in the app's own mode even when its trigger's capsule took the other; grows out of its anchor and back into it. */
export function Panel(props: PanelProps) {
  if (!props.open) return null;
  return (
    <AppModeScope>
      <PanelGlass {...props} />
    </AppModeScope>
  );
}

/** How long a panel's opening morph runs before its content switches from its cached raster to live drawing. */
const PANEL_MORPH_CACHE_MS = 420;

function PanelGlass({ id, anchor, onClose, side = "bottom", align = "end", gap = 8, w, h, maxH, label, onHover, modal = true, focusSelf = false, replace = false, radius: r = POPOVER_GLASS_RADIUS, children }: PanelProps) {
  const g = menuGlass(useTokens());
  const fx = replace ? g.morphReplace : g.morph;
  // While the glass morphs open, rasterizing the panel's contents once into a node cache turns
  // 400–700 moving glyph instances into 1 quad, keeping Rune's partial-damage & held-glass fast
  // path active across the whole bloom. Once settled, live drawing resumes and the raster frees.
  const [opening, setOpening] = useState(Boolean(fx));
  useEffect(() => {
    if (!fx) return;
    const timer = window.setTimeout(() => setOpening(false), PANEL_MORPH_CACHE_MS);
    return () => window.clearTimeout(timer);
  }, [fx]);
  // Mounted while open: its opening and its closing are sheet moments on the phone's lag recorder.
  useLayoutEffect(() => {
    notePhoneMoment("sheet", 0.6);
    return () => notePhoneMoment("sheet", 0.6);
  }, []);
  return (
    <MenuCloseProvider value={onClose}>
      <col
        id={id}
        role="dialog"
        label={label}
        anchor={{ to: anchor, side, align, gap }}
        raise={layer.popover}
        modal={modal ? { clickOutside: true } : undefined}
        onDismiss={onClose}
        onHover={onHover}
        focusable={focusSelf || undefined}
        tabIndex={focusSelf ? -1 : undefined}
        autoFocus={focusSelf || undefined}
        noWindowDrag
        w={w}
        minW={w ?? 200}
        maxW={w ?? 320}
        h={h}
        maxH={maxH}
        radius={r}
        border={g.border}
        fx={fx}
        fill={g.fill}
        enter={fx ? undefined : g.enter}
        shadows={g.shadows}
        pad={1}
      >
        <col w="full" grow={1} minH={0} shrink clip={fx && opening ? undefined : r - 1}>
          <PanelOpeningContext.Provider value={opening}>
            <DismissLayer.Provider value={onClose}>{children}</DismissLayer.Provider>
          </PanelOpeningContext.Provider>
        </col>
      </col>
    </MenuCloseProvider>
  );
}

/** A catalog icon whose colour follows its hover group (`:hover svg { color }`). */
export function GroupIcon({ icon, size, strokeWidth, color, hoverColor, opacity }: { icon: IconData; size: number; strokeWidth?: number; color: string; hoverColor?: string; opacity?: number }) {
  const data = strokeWidth === undefined ? icon : withStroke(icon, strokeWidth);
  return <icon svg={data.body} name={data.name} view={data.view} size={size} color={color} hoverColor={hoverColor} opacity={opacity} motion={{ dur: 0.12 }} />;
}
