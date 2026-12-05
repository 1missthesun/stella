import { createContext, useContext, useMemo, type ReactNode } from "react";
import { Icon, type IconData } from "../../../../desktop-rune/ui/kit";
import { alpha, fontSize, radius, useTokens } from "../../../../desktop-rune/ui/theme";
import type { Loop } from "../../../../desktop-rune/host/rune-jsx/props";
import { CapsLabel, rt, useRn, type RnColors } from "../kit";

// packages/mobile's onboarding/OnboardingCard.tsx: the card under each of Stella's lines, its
// settled one-line form once answered and its text styles. Its buttons are the kit's Button.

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
  title: rt(fontSize.xl, 600, -0.35, 22),
  body: rt(fontSize.lg, 400, -0.1, 21),
  primary: rt(fontSize.lg, 600, -0.2),
  secondary: rt(fontSize.lg, 500, -0.25),
  rowTitle: rt(fontSize.lg, 600, -0.2),
  rowDesc: rt(fontSize.base, 400, -0.1, 18),
  pillarTitle: rt(fontSize.lg, 600, -0.25),
} as const;

export const SPRING_LAYOUT = 0.42;

/**
 * A card's text field tells the onboarding screen it has focus: while it does, the floating "ask
 * me something" composer steps aside, so the keyboard, the field and the card's actions get the
 * screen to themselves.
 */
export const CardFieldFocus = createContext<(focused: boolean) => void>(() => undefined);
export const useCardFieldFocus = () => useContext(CardFieldFocus);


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

/** A card's inner padding. */
export const CARD_PAD = 18;

export function Card({ children, gap = 14 }: { children: ReactNode; gap?: number }) {
  const c = useOnboardingColors();
  return (
    <col w="full" fill={c.surface} border={c.border} borderWidth={0.5} radius={radius["4xl"]} pad={CARD_PAD} gap={gap} shadows={[{ x: 0, y: 10, blur: 24, color: alpha("#000000", 0.07) }]} layout={SPRING_LAYOUT}>
      {children}
    </col>
  );
}

export function SettledCard({ icon, leading, title, description, tone = "neutral" }: { icon?: IconData; leading?: ReactNode; title: string; description?: string; tone?: "neutral" | "success" }) {
  const c = useOnboardingColors();
  return (
    <row w="full" align="center" gap={12} fill={c.surface} border={c.border} borderWidth={0.5} radius={radius["4xl"]} px={18} py={12} shadows={[{ x: 0, y: 10, blur: 24, color: alpha("#000000", 0.04) }]} enter={{ opacity: 0, dur: 0.26, bounce: 0 }}>
      {leading ?? (
        <box w={32} h={32} radius={radius.full} center shrink={false} fill={tone === "success" ? alpha(c.ok, 0.14) : c.muted}>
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

export function Actions({ children }: { children: ReactNode }) {
  return (
    <row w="full" gap={10} align="center">
      {children}
    </row>
  );
}

export function CardLabel({ children }: { children: string }) {
  return <CapsLabel>{children}</CapsLabel>;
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
