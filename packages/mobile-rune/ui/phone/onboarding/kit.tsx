import { useMemo, type ReactNode } from "react";
import { Icon, type IconData } from "../../../../desktop-rune/ui/kit";
import { alpha, useTokens } from "../../../../desktop-rune/ui/theme";
import type { Loop } from "../../../../desktop-rune/host/rune-jsx/props";
import { Spinner } from "../chat-settings/kit";
import { rt, useRn, type RnColors } from "../rn";

// packages/mobile's onboarding/OnboardingCard.tsx: the card under each of Stella's lines, its
// settled one-line form once answered, its buttons and its text styles.

export type OnboardingColors = RnColors & {
  /** packages/mobile's accentSoft (selectFill): the icon tiles behind accent glyphs. */
  accentSoft: string;
  muted: string;
  card: string;
  textBase: string;
  selectBorder: string;
  panelSurfaceBorder: string;
  userBubbleFill: string;
  userBubbleText: string;
  assistantBubbleText: string;
};

export function useOnboardingColors(): OnboardingColors {
  const t = useTokens();
  const rn = useRn();
  return useMemo(
    () => ({
      ...rn,
      accentSoft: t.c.selectFill,
      muted: t.c.muted,
      card: t.c.card,
      textBase: t.c.textBase,
      selectBorder: t.c.selectBorder,
      panelSurfaceBorder: t.c.panelSurfaceBorder,
      userBubbleFill: t.c.chatUserBubbleFill,
      userBubbleText: t.c.chatUserBubbleText,
      assistantBubbleText: t.c.chatAssistantBubbleText,
    }),
    [rn, t],
  );
}

export const CARD_TEXT = {
  title: rt(17, 600, -0.35, 22),
  body: rt(14.5, 400, -0.1, 21),
  label: rt(11.5, 600, 0.6),
  primary: rt(15, 600, -0.2),
  secondary: rt(15, 500, -0.25),
  rowTitle: rt(14.5, 600, -0.2),
  rowDesc: rt(13, 400, -0.1, 18),
  pillarTitle: rt(15, 600, -0.25),
} as const;

export const SPRING_LAYOUT = 0.42;

export const haptic = (kind: "selection" | "medium"): void => __native.post(JSON.stringify({ cmd: "haptic", kind }));

/** A card's later rows: each fades up a little after the one before, as packages/mobile's rowEntering. */
export function rowEnter(index: number, baseMs: number): Loop {
  const delay = baseMs + index * 70;
  const hold = delay / (delay + 360);
  return {
    kind: "sequence",
    period: (delay + 360) / 1000,
    times: 1,
    ease: "easeOut",
    frames: [
      { at: 0, opacity: 0, y: 8 },
      { at: hold, opacity: 0, y: 8 },
      { at: 1, opacity: 1, y: 0 },
    ],
  };
}

export function Card({ children, gap = 14 }: { children: ReactNode; gap?: number }) {
  const c = useOnboardingColors();
  return (
    <col w="full" fill={c.surface} border={c.border} borderWidth={0.5} radius={24} pad={18} gap={gap} shadows={[{ x: 0, y: 10, blur: 24, color: alpha("#000000", 0.07) }]} layout={SPRING_LAYOUT}>
      {children}
    </col>
  );
}

export function SettledCard({ icon, leading, title, description, tone = "neutral" }: { icon?: IconData; leading?: ReactNode; title: string; description?: string; tone?: "neutral" | "success" }) {
  const c = useOnboardingColors();
  return (
    <row w="full" align="center" gap={12} fill={c.surface} border={c.border} borderWidth={0.5} radius={24} px={18} py={12} shadows={[{ x: 0, y: 10, blur: 24, color: alpha("#000000", 0.04) }]} enter={{ opacity: 0, dur: 0.26, bounce: 0 }}>
      {leading ?? (
        <box w={32} h={32} radius={16} center shrink={false} fill={tone === "success" ? alpha(c.ok, 0.14) : c.muted}>
          {icon ? <Icon icon={icon} size={15} color={tone === "success" ? c.ok : c.text} /> : null}
        </box>
      )}
      <col grow={1} minW={0} gap={1}>
        <text {...CARD_TEXT.rowTitle} color={c.text} maxLines={1}>
          {title}
        </text>
        {description ? (
          <text {...CARD_TEXT.rowDesc} color={c.textMuted} maxLines={2}>
            {description}
          </text>
        ) : null}
      </col>
    </row>
  );
}

export function PrimaryAction({ id, label, onPress, disabled = false, busy = false, icon, grow = true }: { id?: string; label: string; onPress: () => void; disabled?: boolean; busy?: boolean; icon?: IconData; grow?: boolean }) {
  const c = useOnboardingColors();
  const off = disabled || busy;
  return (
    <row
      id={id}
      role="button"
      label={label}
      focusable={!off}
      disabled={off}
      grow={grow ? 1 : undefined}
      minW={0}
      minH={44}
      px={20}
      radius={22}
      align="center"
      justify="center"
      gap={7}
      fill={c.accent}
      opacity={off ? 0.5 : 1}
      motion={{ dur: 0.2, bounce: 0 }}
      pressScale={0.97}
      onPress={off ? undefined : onPress}
    >
      {busy ? (
        <Spinner color={c.accentForeground} size={18} />
      ) : (
        <>
          {icon ? <Icon icon={icon} size={15} color={c.accentForeground} /> : null}
          <text {...CARD_TEXT.primary} color={c.accentForeground} maxLines={1}>
            {label}
          </text>
        </>
      )}
    </row>
  );
}

export function SecondaryAction({ id, label, onPress, disabled = false, grow = false }: { id?: string; label: string; onPress: () => void; disabled?: boolean; grow?: boolean }) {
  const c = useOnboardingColors();
  return (
    <row
      id={id}
      role="button"
      label={label}
      focusable={!disabled}
      disabled={disabled}
      grow={grow ? 1 : undefined}
      minW={0}
      minH={44}
      px={18}
      radius={22}
      align="center"
      justify="center"
      border={c.border}
      borderWidth={0.5}
      opacity={disabled ? 0.5 : 1}
      motion={{ dur: 0.2, bounce: 0 }}
      pressScale={0.97}
      onPress={disabled ? undefined : onPress}
    >
      <text {...CARD_TEXT.secondary} color={c.text} maxLines={1}>
        {label}
      </text>
    </row>
  );
}

export function Actions({ children }: { children: ReactNode }) {
  return (
    <row w="full" gap={10} align="center">
      {children}
    </row>
  );
}

export function CardLabel({ children }: { children: string }) {
  const c = useOnboardingColors();
  return (
    <text {...CARD_TEXT.label} textCase="upper" color={c.textMuted}>
      {children}
    </text>
  );
}

/** A 30 pt accent glyph on its soft tile (the hello pillars, the starters). */
export function IconTile({ icon, size = 30, radius = 10, iconSize = 15 }: { icon: IconData; size?: number; radius?: number; iconSize?: number }) {
  const c = useOnboardingColors();
  return (
    <box w={size} h={size} radius={radius} center shrink={false} fill={c.accentSoft}>
      <Icon icon={icon} size={iconSize} color={c.accent} />
    </box>
  );
}
