import { Children, type ReactNode } from "react";
import { derive, radius, useTokens, type Style, type Tokens } from "../../theme";
import { BUTTON_SIZES, DISABLED_OPACITY, buttonLook, type ButtonSize, type ButtonVariant } from "../Button";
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

/** The kit Button's text per size, as compat `T` props. */
const TEXT = {
  sm: { size: 12, weight: 600, lh: 1.4, em: -0.005 },
  md: { size: 13, weight: 600, lh: 1.4, em: -0.01 },
  lg: { size: 13, weight: 600, lh: 1.4, em: -0.01 },
} as const;

const SIZE_OF = { small: "sm", normal: "md", large: "lg" } as const;

/**
 * Which kit Button a compat Button is: `pill-btn` classes and `data-tone` choose the variant
 * (`--primary` primary, `--danger` danger, `data-tone="destructive"` the solid confirm button,
 * otherwise secondary), `--lg` the large size and every other pill the small one, which is also
 * Settings' row action; a plain Button keeps its variant and size.
 */
export function compatButtonKind(variant: string, size: string, pill: boolean, lg: boolean, tone: string, dataTone: string | undefined): { variant: ButtonVariant; size: ButtonSize } {
  if (dataTone === "destructive") return { variant: "destructive", size: lg || size === "large" ? "lg" : SIZE_OF[size as keyof typeof SIZE_OF] ?? "md" };
  if (pill) return { variant: tone === "primary" ? "primary" : tone === "danger" ? "danger" : "secondary", size: lg ? "lg" : "sm" };
  return { variant: variant === "primary" || variant === "ghost" ? variant : "secondary", size: SIZE_OF[size as keyof typeof SIZE_OF] ?? "md" };
}

function buttonStyle(t: Tokens, key: string): Look {
  const [variant, size, active, disabled] = key.split(":") as [ButtonVariant, ButtonSize, string, string];
  const s = BUTTON_SIZES[size];
  const l = buttonLook(t, variant);
  const off = disabled === "1";
  const on = active === "1";
  const look: Look = {
    h: s.h,
    minW: s.h,
    px: s.px,
    gap: s.gap,
    radius: radius.full,
    fill: on ? t.c.buttonSecondaryHover : l.fill,
    text: { ...TEXT[size], color: l.text },
    motion: { dur: 0.15 },
  };
  if (off) return { ...look, opacity: DISABLED_OPACITY };
  return { ...look, hover: on ? t.c.buttonSecondaryHover : l.hover, press: l.press, hoverColor: l.hoverText, pressScale: l.pressScale };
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

/** desktop-ui's `Button` (with its `pill-btn` classes), drawn as the kit Button: see `compatButtonKind`. */
export function Button({ variant = "secondary", size = "normal", className = "", type, onClick, disabled = false, title, children, "aria-label": ariaLabel, "aria-expanded": expanded, "aria-pressed": pressed, "data-tone": dataTone, ...rest }: ButtonProps) {
  const t = useTokens();
  const submit = useFormSubmit();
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
  const kind = compatButtonKind(variant, size, pill, lg, tone, dataTone);
  const key = `${kind.variant}:${kind.size}:${active ? 1 : 0}:${disabled ? 1 : 0}`;
  const { text, ...look } = derive(t, `compat-button:${key}`, (t) => buttonStyle(t, key));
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
  return (
    <Surface slot="button" as="row" variant={kind.variant} {...row}>
      {content}
    </Surface>
  );
}
