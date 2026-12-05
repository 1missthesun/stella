import { useT } from "@/shared/i18n";
import { Icon, Icons, type IconData } from "../../../../../desktop-rune/ui/kit";
import { glyph } from "../../icons";
import { onboardingGlyph } from "../glyphs";
import { Button } from "../../kit";
import { Card, CardLabel, CARD_TEXT, IconTile, rowEnter, useOnboardingColors } from "../card";
import { radius } from "../../../../../desktop-rune/ui/theme";

const STARTERS: { key: string; icon: () => IconData }[] = [
  { key: "plan", icon: () => glyph("clock") },
  { key: "gift", icon: () => onboardingGlyph("gift") },
  { key: "remind", icon: () => Icons.stella.MessageSquare },
  { key: "explain", icon: () => glyph("search") },
];

export function ReadyCard({ active, fresh, onStart }: { active: boolean; fresh: boolean; onStart: (prompt?: string) => void }) {
  const t = useT();
  const c = useOnboardingColors();
  return (
    <Card>
      <CardLabel>{t("mobile.onboarding.ready.startersLabel")}</CardLabel>
      <col w="full" gap={8}>
        {STARTERS.map((starter, index) => {
          const title = t(`mobile.onboarding.ready.starters.${starter.key}.title`);
          const prompt = t(`mobile.onboarding.ready.starters.${starter.key}.prompt`);
          return (
            <row
              key={starter.key}
              id={`phone-onboarding-starter-${starter.key}`}
              role="button"
              label={prompt}
              focusable={active}
              w="full"
              align="center"
              gap={11}
              px={12}
              py={11}
              radius={radius["2xl"]}
              fill={c.background}
              border={c.border}
              borderWidth={0.5}
              pressScale={0.975}
              loop={fresh ? rowEnter(index, 200) : undefined}
              onPress={active ? () => onStart(prompt) : undefined}
            >
              <IconTile icon={starter.icon()} size={28} radius={radius.md} iconSize={14} />
              <col grow={1} minW={0} gap={1}>
                <text {...CARD_TEXT.rowTitle} color={c.text} maxLines={1}>
                  {title}
                </text>
                <text {...CARD_TEXT.rowDesc} color={c.textMuted} maxLines={2}>
                  {prompt}
                </text>
              </col>
              <Icon icon={glyph("arrow-up-right")} size={13} color={c.textMuted} />
            </row>
          );
        })}
      </col>
      <Button variant="primary" id="phone-onboarding-start" label={t("mobile.onboarding.ready.start")} onPress={() => onStart()} disabled={!active} />
    </Card>
  );
}
