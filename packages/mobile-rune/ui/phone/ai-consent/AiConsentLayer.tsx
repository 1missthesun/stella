import { lazy, Suspense, useState } from "react";
import { AI_DATA_SHARING } from "@stella/contracts/legal-text";
import { useT } from "@/shared/i18n";
import { I18nProviderBase } from "@/shared/i18n/I18nProvider";
import { font, look, ThemeProvider, useTokens } from "../../../../desktop-rune/ui/theme";
import { usePhoneInsets } from "../insets";
import { AI_CONSENT_RECIPIENTS, aiConsent, useAiConsentAsking } from "./ai-consent";

const LegalDialog = lazy(() => import("../../../../desktop-rune/ui/global/legal/LegalDialog").then((m) => ({ default: m.LegalDialog })));

const SIDE = 28;

/** packages/mobile's AiConsentModal: full screen over everything while a request waits on consent. */
export function AiConsentLayer() {
  const asking = useAiConsentAsking();
  return asking ? (
    <I18nProviderBase>
      <ThemeProvider>
        <AiConsentScreen />
      </ThemeProvider>
    </I18nProviderBase>
  ) : null;
}

function AiConsentScreen() {
  const t = useT();
  const tokens = useTokens();
  const insets = usePhoneInsets();
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const c = tokens.c;
  const title = look(27, 600, { lh: 36 / 27, em: -1.5 / 27, family: font.display });
  const intro = look(16, 400, { lh: 23 / 16 });
  const heading = look(15, 600, { em: -0.2 / 15 });
  const body = look(15, 400, { lh: 22 / 15 });

  const section = (key: string, label: string, text: string) => (
    <col key={key} w="full" gap={6} mt={24}>
      <text role="heading" {...heading} color={c.textStrong}>
        {label}
      </text>
      <text {...body} color={c.foreground} selectable>
        {text}
      </text>
    </col>
  );

  return (
    <col id="phone-ai-consent" role="dialog" label={t("mobile.aiConsent.title")} fixed inset={0} raise={210} fill={c.background} pt={insets.top} pb={insets.bottom} modal={{}} onDismiss={aiConsent.decline}>
      <col w="full" grow={1} shrink minH={0} scrollY px={SIDE} pt={36} pb={20}>
        <text role="heading" {...title} color={c.textStrong}>
          {t("mobile.aiConsent.title")}
        </text>
        <text {...intro} color={c.mutedForeground} mt={14} selectable>
          {AI_DATA_SHARING.intro}
        </text>
        {section("data", t("mobile.aiConsent.data"), AI_DATA_SHARING.data)}
        {section("recipients", t("mobile.aiConsent.recipients"), AI_CONSENT_RECIPIENTS)}
        {section("handling", t("mobile.aiConsent.handling"), AI_DATA_SHARING.handling)}
        <text id="phone-ai-consent-privacy" role="link" {...look(14, 400)} color={c.primary} underline mt={28} onPress={() => setPrivacyOpen(true)}>
          {t("mobile.aiConsent.privacy")}
        </text>
      </col>
      <col w="full" gap={10} px={SIDE} pt={16} pb={12} borderSides={[0.5, 0, 0, 0]} border={c.border} shrink={false}>
        <box id="phone-ai-consent-agree" role="button" label={t("mobile.aiConsent.agree")} w="full" h={54} radius={14} fill={c.primary} center pressScale={0.98} onPress={aiConsent.agree}>
          <text {...look(17, 600, { em: -0.3 / 17 })} color={c.primaryForeground}>
            {t("mobile.aiConsent.agree")}
          </text>
        </box>
        <box id="phone-ai-consent-decline" role="button" label={t("mobile.aiConsent.decline")} w="full" h={44} center onPress={aiConsent.decline}>
          <text {...look(15, 500)} color={c.mutedForeground}>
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
  );
}
