import { derive, font, fontSize, look, radius, useTokens } from "../theme";
import { DISABLED_OPACITY } from "./Button";

export type SwitchProps = {
  id: string;
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  label?: string;
  hideLabel?: boolean;
  description?: string;
  disabled?: boolean;
};

const SWITCH_KEYS = ["Space", "Enter"];
const MOTION_150 = { dur: 0.15 } as const;
const THUMB_ON = { left: 13, top: 1 } as const;
const THUMB_OFF = { left: 0, top: 0 } as const;
const LABEL_TEXT = look(fontSize.sm, font.sansWeight, { lh: 1.67 });
const DESC_TEXT = look(fontSize.sm, font.sansWeight);

/** desktop-ui's `Switch` (`[data-component="switch"]`): label, description and a 28×16 track with a sliding thumb, in one row; disabled only stops it. */
export function Switch({ id, checked, onCheckedChange, label, hideLabel, description, disabled = false }: SwitchProps) {
  const t = useTokens();
  const c = t.c;
  const toggle = disabled ? undefined : () => onCheckedChange?.(!checked);
  return (
    <row id={`${id}-row`} gap={8} align="center" opacity={disabled ? DISABLED_OPACITY : undefined}>
      {label && !hideLabel ? (
        <text {...LABEL_TEXT} color={c.foreground} onPress={toggle}>
          {label}
        </text>
      ) : null}
      {description ? (
        <text {...DESC_TEXT} color={c.mutedForeground} shrink>
          {description}
        </text>
      ) : null}
      <SwitchTrack id={id} label={label} checked={checked} disabled={disabled} onToggle={toggle} />
    </row>
  );
}

/** The switch itself, a 28×16 track with a sliding thumb, for a caller that lays out its own label. */
export function SwitchTrack({ id, label, checked, disabled = false, onToggle }: { id: string; label?: string; checked: boolean; disabled?: boolean; onToggle?: () => void }) {
  const t = useTokens();
  const c = t.c;
  const focusRing = derive(t, "focus-ring:2:2", (tk) => ({ width: 2, offset: 2, color: tk.c.ring }));
  const toggle = disabled ? undefined : onToggle;
  return (
    <box
      id={id}
      role="switch"
      label={label}
      checked={checked}
      disabled={disabled}
      focusable={!disabled}
      keys={SWITCH_KEYS}
      onKey={toggle}
      focusRing={focusRing}
      w={28}
      h={16}
      radius={radius.sm}
      fill={checked ? c.primary : c.muted}
      border={checked ? c.primary : c.border}
      hoverBorder={disabled || checked ? undefined : c.ring}
      motion={MOTION_150}
      onPress={toggle}
    >
      <box
        id={`${id}-thumb`}
        absolute={checked ? THUMB_ON : THUMB_OFF}
        w={checked ? 14 : 16}
        h={checked ? 14 : 16}
        radius={radius.xs}
        fill={checked ? c.primaryForeground : c.background}
        border={checked ? undefined : c.border}
        shadows={t.shadow.subtle}
        layout={0.15}
        motion={MOTION_150}
      />
    </box>
  );
}
