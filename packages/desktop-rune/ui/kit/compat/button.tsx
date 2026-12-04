import { Children, type ReactNode } from "react";
import { useContext } from "react";
import { derive, font, mix, mixOklch, radius, useTokens, type Style, type Tokens } from "../../theme";
import { SettingsScreenScope } from "../../global/shared/pill.styles";
import { domEvent, useFormSubmit, type DomEvent } from "./press";
import { Ink, T, flowChildren } from "./text";
import { APP_TEXT, TextScope } from "./scope";
import { Surface } from "../../looks/seams";
import type { BoxProps } from "../../rune";

export type ButtonProps = Omit<Style, "size" | "onPress"> & {
  variant?: "primary" | "secondary" | "ghost";
  size?: "small" | "normal" | "large";
  className?: string;
  type?: "button" | "submit" | "reset";
  onClick?: (e: DomEvent) => void;
  disabled?: boolean;
  title?: string;
  "aria-label"?: string;
  "aria-expanded"?: boolean;
  "aria-pressed"?: boolean;
  "data-tone"?: string;
  children?: ReactNode;
  [data: `data-${string}`]: unknown;
};

type Look = Style & { text: Style };

const SIZE = {
  small: { h: 22, px: 8, gap: 4, size: 12, lh: 1.67 },
  normal: { h: 24, px: 6, gap: 6, size: 12, lh: 2 },
  large: { h: 32, px: 12, gap: 8, size: 14, lh: 1.43 },
} as const;

function buttonLook(t: Tokens, key: string): Look {
  const [variant, size, pill, lg, active, tone, disabled, inSettings] = key.split(":");
  const c = t.c;
  const sz = SIZE[size as keyof typeof SIZE];
  const off = disabled === "1";
  if (pill === "1" && inSettings === "1") {
    const text = { size: 14.5, weight: 600, em: -0.012, color: c.interactive };
    const look: Look = { h: 28, py: 5, px: 9, mx: -9, my: -5, gap: sz.gap, radius: 7, text, motion: { dur: 0.15 } };
    if (tone === "primary") {
      const primary: Look = { ...look, mx: 0, my: 0, py: 6, px: 14, radius: radius.full, fill: c.interactive, text: { ...text, color: c.interactiveForeground } };
      return off ? { ...primary, opacity: 0.45 } : { ...primary, hover: mix(c.foreground, 10, c.interactive), press: mix(c.foreground, 16, c.interactive) };
    }
    if (off) return { ...look, opacity: 0.45, text: tone === "danger" ? { ...text, color: c.destructive } : text };
    if (tone === "danger") return { ...look, hover: mixOklch(c.destructive, 9, "transparent"), press: mix(c.foreground, 10, "transparent"), text: { ...text, color: c.destructive } };
    return { ...look, hover: mixOklch(c.foreground, 6, "transparent"), press: mix(c.foreground, 10, "transparent") };
  }
  if (pill === "1") {
    const large = lg === "1";
    const look: Look = {
      h: large || size === "large" ? 32 : 24,
      px: (large ? 16 : 12) + 1,
      gap: sz.gap,
      radius: radius.full,
      border: c.border,
      text: { size: large ? 12 : sz.size, weight: 500, em: 0, color: c.textWeak },
      motion: { dur: 0.15 },
    };
    if (off) return { ...look, opacity: 0.45, border: active === "1" ? c.selectBorder : tone === "primary" ? c.interactive : look.border };
    if (active === "1") return { ...look, fill: c.selectFill, border: c.selectBorder, hover: c.selectFill, hoverBorder: c.selectBorder, text: { ...look.text, color: c.selectText } };
    if (tone === "primary") {
      const hover = mix(c.foreground, 10, c.interactive);
      return { ...look, fill: c.interactive, border: c.interactive, hover, hoverBorder: hover, press: mix(c.foreground, 16, c.interactive), text: { ...look.text, color: c.interactiveForeground } };
    }
    if (tone === "danger") return { ...look, hover: mix(c.destructive, 8, "transparent"), hoverBorder: c.destructive, hoverColor: c.destructive, press: mix(c.foreground, 10, "transparent") };
    return { ...look, hover: mix(c.foreground, 6, "transparent"), press: mix(c.foreground, 10, "transparent"), hoverColor: c.textBase };
  }
  const look: Look = { h: sz.h, px: sz.px + 1, gap: sz.gap, radius: radius.md, text: { size: sz.size, weight: font.emphasisWeight, lh: sz.lh, em: -0.01 }, motion: { dur: 0.15 } };
  if (variant === "primary") return off ? { ...look, fill: c.primary, border: c.border, opacity: 0.5, text: { ...look.text, color: c.primaryForeground } } : { ...look, fill: c.primary, border: c.border, hover: c.primaryHover, press: c.primaryPress, text: { ...look.text, color: c.primaryForeground } };
  if (variant === "ghost") return off ? { ...look, opacity: 0.7, text: { ...look.text, color: c.mutedForeground } } : { ...look, hover: c.ghostHover, press: c.ghostPress, text: { ...look.text, color: c.foreground } };
  return off
    ? { ...look, fill: c.muted, shadows: t.shadow.xsBorder, text: { ...look.text, color: c.mutedForeground } }
    : { ...look, fill: c.buttonSecondaryBase, hover: c.buttonSecondaryHover, shadows: t.shadow.xsBorder, pressScale: 0.99, text: { ...look.text, color: c.secondaryForeground } };
}

const textual = (children: ReactNode) => {
  if (typeof children === "string" || typeof children === "number") return true;
  if (children === null || children === undefined || typeof children === "boolean") return true;
  return Children.toArray(children).every((c) => typeof c === "string" || typeof c === "number");
};

const plainLabel = (children: ReactNode): string => {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  return Children.toArray(children).join("");
};

/** desktop-ui's `Button` with its `pill-btn` classes (`--lg`, `--active`, `--primary`, `--danger`) as they compute in Electron. */
export function Button({ variant = "secondary", size = "normal", className = "", type, onClick, disabled = false, title, children, "aria-label": ariaLabel, "aria-expanded": expanded, "aria-pressed": pressed, ...rest }: ButtonProps) {
  const t = useTokens();
  const submit = useFormSubmit();
  const inSettings = useContext(SettingsScreenScope);
  let pill = false;
  let lg = false;
  let active = false;
  let tone = "";
  if (className) {
    const classes = className.split(/\s+/);
    pill = classes.includes("pill-btn");
    if (pill) {
      lg = classes.includes("pill-btn--lg");
      active = classes.includes("pill-btn--active");
      tone = classes.includes("pill-btn--primary") ? "primary" : classes.includes("pill-btn--danger") ? "danger" : "";
    }
  }
  const key = `${variant}:${size}:${pill ? 1 : 0}:${lg ? 1 : 0}:${active ? 1 : 0}:${tone}:${disabled ? 1 : 0}:${inSettings ? 1 : 0}`;
  const { text, ...look } = derive(t, `compat-button:${key}`, (t) => buttonLook(t, key));
  const focusRing = derive(t, "focus-ring:2:2", (tk) => ({ width: 2, offset: 2, color: tk.c.ring }));
  let style: Style | undefined;
  for (const k in rest) {
    if (!k.startsWith("data-")) {
      style ??= {};
      (style as Record<string, unknown>)[k] = rest[k as keyof typeof rest];
    }
  }
  const color = (style?.color as string | undefined) ?? text.color;
  const isText = textual(children);
  const row = {
    role: "button",
    label: ariaLabel ?? (isText ? plainLabel(children) : title),
    title,
    expanded,
    selected: pressed,
    focusable: !disabled,
    disabled,
    focusRing,
    align: "center",
    justify: "center",
    ...look,
    ...style,
    onPress: disabled
      ? undefined
      : () => {
          onClick?.(domEvent());
          if (type === "submit") submit?.();
        },
  } satisfies BoxProps;
  const content = (
    <TextScope base={APP_TEXT}>
      <Ink.Provider value={color}>
        {isText ? (
          <T {...text} color={color} nowrap shrink={false}>
            {children}
          </T>
        ) : (
          flowChildren(children, { ...text, color, nowrap: true })
        )}
      </Ink.Provider>
    </TextScope>
  );
  if (!pill) return <row {...row}>{content}</row>;
  return (
    <Surface slot="pill" as="row" variant={active ? "active" : tone || "default"} {...row}>
      {content}
    </Surface>
  );
}
