import { useEffect, useMemo, useState } from "react";
import { useT } from "@/shared/i18n";
import { openExternalUrl } from "@/platform/desktop/open-external";
import { Icon, Icons } from "../../../../../desktop-rune/ui/kit";
import { alpha } from "../../../../../desktop-rune/ui/theme";
import type { Frame, Loop } from "../../../../../desktop-rune/host/rune-jsx/props";
import { useComputerMode } from "../../../computer/computer-mode";
import { useAccountComputers, usePairedComputers } from "../../chat-settings/destination";
import { tapLight, Button } from "../../kit";
import { glyph } from "../../icons";
import { onboardingGlyph } from "../glyphs";
import { Actions, Card, CARD_TEXT, SettledCard, useOnboardingColors } from "../card";
import { useAppVisible } from "../use-app-visible";

const SITE_URL = ((import.meta.env.VITE_STELLA_WEB_URL as string | undefined)?.trim() || "https://stella.sh").replace(/\/+$/, "");

const ART_W = 240;
const ART_H = 72;
const FROM_X = 34;
const TO_X = 190;
const BASE_Y = 58;
const ARC_LIFT = 30;
const ARC_Y = BASE_Y - 18;
const HOP_S = 2.6;
const CHIP = 18;
const SAMPLES = 52;

const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const ping = (raw: number) => (raw > 0.6 && raw < 0.85 ? Math.sin(((raw - 0.6) / 0.25) * Math.PI) : 0);

/** packages/mobile's HopArt chip: Stella's star hops from the phone over to the computer, again and again. */
const CHIP_HOP: Loop = (() => {
  const frames: Frame[] = [];
  for (let i = 0; i <= SAMPLES; i += 1) {
    const raw = i / SAMPLES;
    const eased = ease(Math.min(1, raw / 0.62));
    const x = FROM_X + (TO_X - FROM_X) * eased;
    const y = ARC_Y - ARC_LIFT * 4 * eased * (1 - eased);
    const opacity = raw < 0.06 ? raw / 0.06 : raw > 0.62 ? Math.max(0, 1 - (raw - 0.62) / 0.12) : 1;
    frames.push({ at: raw, x: x - CHIP / 2, y: y - CHIP / 2, opacity, scale: 0.8 + 0.25 * Math.sin(Math.PI * eased) });
  }
  return { kind: "sequence", period: HOP_S, ease: "linear", frames };
})();

const SCREEN_PING: Loop = {
  kind: "sequence",
  period: HOP_S,
  ease: "linear",
  frames: Array.from({ length: SAMPLES + 1 }, (_, i): Frame => ({ at: i / SAMPLES, scale: 1 + 0.05 * ping(i / SAMPLES) })),
};

const GLOW_PING: Loop = {
  kind: "sequence",
  period: HOP_S,
  ease: "linear",
  frames: Array.from({ length: SAMPLES + 1 }, (_, i): Frame => ({ at: i / SAMPLES, opacity: ping(i / SAMPLES) * 0.7 })),
};

const ARC_SVG = (color: string) =>
  `<path d="M ${FROM_X} ${ARC_Y} Q ${(FROM_X + TO_X) / 2} ${ARC_Y - ARC_LIFT * 2} ${TO_X} ${ARC_Y}" stroke="${color}" stroke-width="1.5" stroke-dasharray="3 5" fill="none" stroke-linecap="round"/>`;

function HopArt({ connected, running }: { connected: boolean; running: boolean }) {
  const c = useOnboardingColors();
  const arc = useMemo(() => ARC_SVG(c.border), [c.border]);
  return (
    <row w="full" justify="center" inert>
      <box w={ART_W} h={ART_H} clip={0}>
        <icon svg={arc} name={`phone/onboarding/hop-arc/${c.border}`} view={ART_W} size={ART_W} absolute={{ left: 0, top: 0 }} />
        <col absolute={{ left: FROM_X - 15, top: BASE_Y - 44 }} w={30} h={52} radius={8} border={c.textMuted} borderWidth={1.5} fill={c.background} px={4} pt={4} gap={4}>
          <box selfAlign="center" w={9} h={3} radius={2} fill={c.textMuted} mb={2} />
          <box selfAlign="end" w={14} h={6} radius={3} fill={c.userBubbleFill} />
          <box selfAlign="start" w={16} h={6} radius={3} fill={c.muted} />
        </col>
        <col absolute={{ left: TO_X - 38, top: BASE_Y - 40 }} w={76} align="center" scale={connected ? 1.03 : 1} motion={{ dur: 0.36, bounce: 0.3 }}>
          <col w="full" align="center" loop={running ? SCREEN_PING : undefined}>
          <box w={66} h={44} radius={6} border={c.textMuted} borderWidth={1.5} fill={c.background} center clip={6}>
            <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} fill={c.accentSoft} opacity={connected ? 0.9 : 0} motion={{ dur: 0.36, bounce: 0 }} />
            {running ? <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} fill={c.accentSoft} loop={GLOW_PING} /> : null}
            {connected ? (
              <box w={22} h={22} radius={11} center fill={c.ok} enter={{ opacity: 0, scale: 0.3, dur: 0.4, bounce: 0.4 }}>
                <Icon icon={glyph("check")} size={12} color={c.accentForeground} />
              </box>
            ) : null}
          </box>
          <box w={82} h={4} radius={2} fill={c.textMuted} mt={2} />
          </col>
        </col>
        {running ? (
          <box absolute={{ left: 0, top: 0 }} w={CHIP} h={CHIP} radius={CHIP / 2} center fill={c.accent} shadows={[{ x: 0, y: 3, blur: 6, color: alpha(c.accent, 0.35) }]} loop={CHIP_HOP}>
            <Icon icon={onboardingGlyph("star")} size={10} color={c.accentForeground} />
          </box>
        ) : null}
      </box>
    </row>
  );
}

const shortName = (label: string | undefined) => label?.trim().replace(/\.local$/i, "") || null;

export function ComputerCard({ active, answered, onScreen, onAnswer }: { active: boolean; answered: "done" | "skipped" | undefined; onScreen: boolean; onAnswer: (answer: "done" | "skipped") => void }) {
  const t = useT();
  const c = useOnboardingColors();
  const visible = useAppVisible();
  const paired = useComputerMode();
  const pairedComputers = usePairedComputers();
  const accountComputers = useAccountComputers(active && !answered && !paired);
  const [computerName, setComputerName] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!active || answered) return;
    if (paired) {
      setComputerName(shortName(pairedComputers.find((computer) => computer.id === paired)?.name));
      return;
    }
    if (!accountComputers || accountComputers.length === 0) return;
    const first = accountComputers.find((computer) => computer.status === "online") ?? accountComputers[0]!;
    setComputerName(shortName(first.label ?? first.device.label));
  }, [active, answered, paired, pairedComputers, accountComputers]);

  const connected = computerName !== undefined;
  const name = computerName ?? t("mobile.computer.defaultDeviceLabel");

  if (answered) {
    return connected ? (
      <SettledCard icon={Icons.stella.Monitor} tone="success" title={t("mobile.onboarding.computer.connectedTo", { name })} />
    ) : (
      <SettledCard icon={Icons.stella.Monitor} title={t("mobile.onboarding.computer.settledSkippedTitle")} />
    );
  }

  return (
    <Card>
      <HopArt connected={connected} running={active && onScreen && visible && !connected} />
      <text {...CARD_TEXT.title} color={c.text}>
        {connected ? t("mobile.onboarding.computer.connectedTo", { name }) : t("mobile.onboarding.computer.title")}
      </text>
      {connected ? null : (
        <text {...CARD_TEXT.body} color={c.textMuted}>
          {t("mobile.onboarding.computer.body")}
        </text>
      )}
      <Actions>
        {connected ? (
          <Button variant="primary" grow id="phone-onboarding-computer-continue" label={t("mobile.common.continue")} onPress={() => onAnswer("done")} disabled={!active} />
        ) : (
          <>
            <Button variant="primary" grow
              id="phone-onboarding-computer-get"
              label={t("mobile.onboarding.computer.getDesktop")}
              icon={glyph("arrow-up-right")}
              disabled={!active}
              onPress={() => {
                tapLight();
                openExternalUrl(SITE_URL);
              }}
            />
            <Button variant="secondary" id="phone-onboarding-computer-later" label={t("mobile.onboarding.computer.later")} onPress={() => onAnswer("skipped")} disabled={!active} />
          </>
        )}
      </Actions>
    </Card>
  );
}
