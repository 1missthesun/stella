import { useState, type ReactNode } from "react";
import { derive, font, fontSize, look, mix, radius, useTokens, type Tokens } from "../theme";
import { DISABLED_OPACITY } from "./Button";
import { Icon, type IconData } from "./icons";

export type TextFieldProps = {
  id: string;
  value?: string;
  placeholder?: string;
  label?: string;
  hideLabel?: boolean;
  description?: string;
  error?: string;
  /** `boxed` (default): the 32 tall field with an edge. `bare`: just the text, for editing in place inside a component (composer, rename in place). */
  variant?: "boxed" | "bare";
  /** A leading icon (search fields). */
  icon?: IconData;
  /** A small control at the field's end (a search field's clear ×). */
  trailing?: ReactNode;
  multiline?: boolean;
  /** A multiline field's height in lines at rest (it still grows with its text). */
  rows?: number;
  /** A fixed width (a short number field in a row of controls); the field fills its row otherwise. */
  width?: number;
  /** The longest text it takes; typing past it is cut off. */
  maxLength?: number;
  secure?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  disabled?: boolean;
  onValueChange?: (value: string) => void;
  onSubmit?: (value: string) => void;
  /** Escape while typing (clear a search before the dialog closes). */
  onEscape?: () => void;
  /** The most characters it takes; longer input is cut. */
  maxLength?: number;
  /** Spell checking (on by default). */
  spellcheck?: boolean;
  /** A code (one-time code, card number): monospaced and widely spaced. */
  code?: boolean;
};

/** A field's text: 13 regular. */
export const FIELD_TEXT = look(fontSize.base, font.sansWeight, { lh: 1.45 });
export const FIELD_H = 32;
const CODE_TEXT = { family: "mono", tracking: Math.round(fontSize.base * 0.14 * 1000) / 1000 } as const;
const META_TEXT = look(fontSize.sm, font.sansWeight, { lh: 1.5 });
const LABEL_TEXT = look(fontSize.sm, font.emphasisWeight, { lh: 1.5 });
const MOTION_120 = { dur: 0.12 } as const;
const ESCAPE = ["Escape"];

/** The boxed field's colours (also the compat field's and the select's). */
export function fieldLook(t: Tokens) {
  return derive(t, "kit-field", (t) => ({ fill: t.c.background, edge: t.c.border, hoverEdge: t.c.borderStrong, errorFill: mix(t.c.destructive, 8, t.c.background) }));
}

/** Stella's one text field: label, a 32 tall boxed field (8 corner) that trades its edge for the focus ring, description, error. */
export function TextField({ id, value, placeholder, label, hideLabel, description, error, variant = "boxed", icon, trailing, multiline, rows, width, maxLength, secure, readOnly, autoFocus, disabled, onValueChange, onSubmit, onEscape, maxLength, spellcheck, code }: TextFieldProps) {
  const t = useTokens();
  const c = t.c;
  const f = fieldLook(t);
  const [focused, setFocused] = useState(false);
  const input = (
    <input
      id={id}
      value={value}
      placeholder={placeholder}
      placeholderColor={c.textWeaker}
      multiline={multiline}
      secure={secure}
      readOnly={readOnly || disabled}
      autoFocus={autoFocus}
      label={label ?? placeholder}
      {...FIELD_TEXT}
      {...(code ? CODE_TEXT : null)}
      spellcheck={spellcheck}
      color={c.textStrong}
      w="full"
      grow={1}
      shrink
      minW={0}
      minH={multiline && rows ? rows * FIELD_TEXT.lineHeight : undefined}
      onFocus={setFocused}
      onInput={maxLength && onValueChange ? (next: string) => onValueChange(next.slice(0, maxLength)) : onValueChange}
      onSubmit={onSubmit}
      keys={onEscape ? ESCAPE : undefined}
      onKey={onEscape ? () => onEscape() : undefined}
    />
  );
  if (variant === "bare") return <col w={width ?? "full"} opacity={disabled ? DISABLED_OPACITY : undefined}>{input}</col>;
  return (
    <col w={width ?? "full"} gap={6} align="start" opacity={disabled ? DISABLED_OPACITY : undefined}>
      {label && !hideLabel ? (
        <text {...LABEL_TEXT} color={c.textWeak}>
          {label}
        </text>
      ) : null}
      <row
        id={`${id}-wrapper`}
        w="full"
        minH={FIELD_H}
        pl={icon ? 10 : 12}
        pr={12}
        py={multiline ? 6 : 0}
        gap={8}
        align={multiline ? "start" : "center"}
        radius={radius.md}
        fill={error ? f.errorFill : f.fill}
        border={error ? c.destructive : focused ? undefined : f.edge}
        hoverBorder={error || focused || disabled ? undefined : f.hoverEdge}
        shadows={focused && !error ? t.shadow.focusRing : undefined}
        motion={MOTION_120}
      >
        {icon ? <Icon icon={icon} size={16} color={c.textWeak} /> : null}
        {input}
        {trailing}
      </row>
      {description ? (
        <text {...META_TEXT} color={c.textWeak}>
          {description}
        </text>
      ) : null}
      {error ? (
        <text {...LABEL_TEXT} color={c.destructive}>
          {error}
        </text>
      ) : null}
    </col>
  );
}