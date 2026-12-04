import { lazy, Suspense, useState } from "react";
import { useT } from "@/shared/i18n";
import { I18nProviderBase } from "@/shared/i18n/I18nProvider";
import { ThemeProvider } from "../../../../desktop-rune/ui/theme";
import { isSelfHostedLaunch } from "../../../js/servers";
import { usePhoneInsets } from "../insets";
import { rt, useRn } from "../rn";
import { aiConsent, useAiConsentAsking } from "./ai-consent";

const LegalDialog = lazy(() => import("../../../../desktop-rune/ui/global/legal/LegalDialog").then((m) => ({ default: m.LegalDialog })));

// The AI data-sharing ask (App Review 5.1.1(i)/5.1.2(i)) as a short sheet from the bottom: what is
// sent, who receives it, the Privacy Policy, and an explicit Continue. "Not now" (or a tap outside)
// sends nothing. The full disclosure lives in the Privacy Policy; ai-consent.ts keys the stored
// answer to that text, so changing this sheet's wording never asks again.

const RAISE = 210;
const SIDE = 24;
const RADIUS = 22;

const F = {
  title: rt(20, 600, -0.45, 26),
  body: rt(16, 400, -0.15, 23),
  note: rt(14, 400, -0.05, 20),
  link: rt(14, 500, -0.05, 20),
  agree: rt(17, 600, -0.3),
  decline: rt(15, 500),
} as const;

export function AiConsentLayer() {
  const asking = useAiConsentAsking();
  return asking ? (
    <I18nProviderBase>
      <ThemeProvider>
        <AiConsentSheet />
      </ThemeProvider>
    </I18nProviderBase>
  ) : null;
}

function AiConsentSheet() {
  const t = useT();
  const c = useRn();
  const insets = usePhoneInsets();
  const [privacyOpen, setPrivacyOpen] = useState(false);

  return (
    <>
      <box fixed absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} raise={RAISE} fill="rgba(0,0,0,0.32)" inert enter={{ opacity: 0, dur: 0.28, bounce: 0 }} />
      <col
        id="phone-ai-consent"
        role="dialog"
        label={t("mobile.aiConsent.title")}
        fixed
        absolute={{ left: 0, right: 0, bottom: 0 }}
        raise={RAISE + 1}
        fill={c.background}
        corners={[RADIUS, RADIUS, 0, 0]}
        clip={RADIUS}
        borderSides={[0.5, 0, 0, 0]}
        border={c.border}
        px={SIDE}
        pt={28}
        pb={Math.max(insets.bottom, 16) + 8}
        modal={{}}
        onDismiss={aiConsent.decline}
        enter={{ y: 420, dur: 0.38, bounce: 0 }}
      >
        <text role="heading" {...F.title} color={c.text}>
          {t("mobile.aiConsent.title")}
        </text>
        <text {...F.body} color={c.text} mt={10} selectable>
          {isSelfHostedLaunch ? t("mobile.aiConsent.bodySelfHosted") : t("mobile.aiConsent.body")}
        </text>
        <row mt={10} gap={4} align="center" wrap>
          {isSelfHostedLaunch ? null : (
            <text {...F.note} color={c.textMuted}>
              {t("mobile.aiConsent.selfHost")}
            </text>
          )}
          <text id="phone-ai-consent-privacy" role="link" {...F.link} color={c.textMuted} underline onPress={() => setPrivacyOpen(true)}>
            {t("mobile.aiConsent.privacy")}
          </text>
        </row>
        <col w="full" gap={4} mt={24}>
          <box id="phone-ai-consent-agree" role="button" label={t("mobile.aiConsent.agree")} w="full" h={52} radius={14} fill={c.accent} center pressScale={0.98} onPress={aiConsent.agree}>
            <text {...F.agree} color={c.accentForeground}>
              {t("mobile.aiConsent.agree")}
            </text>
          </box>
          <box id="phone-ai-consent-decline" role="button" label={t("mobile.aiConsent.decline")} w="full" h={46} center onPress={aiConsent.decline}>
            <text {...F.decline} color={c.textMuted}>
              {t("mobile.aiConsent.decline")}
            </text>
          </box>
        </col>
        {privacyOpen ? (
          <Suspense fallback={null}>
            <LegalDialog
              document="privacy"
              onOpenChange={(open) => {
                if (!open) setPrivacyOpen(false);
              }}
            />
          </Suspense>
        ) : null}
      </col>
    </>
  );
}
