import { useState } from "react";
import { useT } from "@/shared/i18n";
import { I18nProviderBase } from "@/shared/i18n/I18nProvider";
import { Form, TextField } from "../../../../desktop-rune/ui/kit/compat";
import { font, look, ThemeProvider, useTokens } from "../../../../desktop-rune/ui/theme";
import { usePhoneInsets } from "../insets";
import { answerViewLocation, IP_LOCATION_SERVICES, PLACE_SEARCH_SERVICE, searchPlace, useViewLocationAsk, type ViewLocationAsk } from "./view-location";

const SIDE = 28;

/** Asks, for one View, before anything finds out where the phone is. */
export function ViewLocationLayer() {
  const ask = useViewLocationAsk();
  return ask ? (
    <I18nProviderBase>
      <ThemeProvider>
        <ViewLocationScreen key={ask.viewId} ask={ask} />
      </ThemeProvider>
    </I18nProviderBase>
  ) : null;
}

function ViewLocationScreen({ ask }: { ask: ViewLocationAsk }) {
  const t = useT();
  const tokens = useTokens();
  const insets = usePhoneInsets();
  const c = tokens.c;
  const [place, setPlace] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decline = () => answerViewLocation({ kind: "declined" });

  const submitPlace = async () => {
    if (!place.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const found = await searchPlace(place);
      if (!found) {
        setError(t("mobile.viewLocation.notFound"));
        return;
      }
      answerViewLocation({ kind: "place", ...found });
    } catch {
      setError(t("mobile.viewLocation.searchFailed"));
    } finally {
      setBusy(false);
    }
  };

  const body = look(15, 400, { lh: 22 / 15 });
  return (
    <col id="phone-view-location" role="dialog" label={t("mobile.viewLocation.title", { view: ask.title })} fixed inset={0} raise={210} fill={c.background} pt={insets.top} pb={insets.bottom} keyboard={{ pad: [insets.bottom, 16] }} modal={{}} onDismiss={decline}>
      <col w="full" grow={1} shrink minH={0} scrollY px={SIDE} pt={36} pb={20} gap={14}>
        <text role="heading" {...look(24, 600, { lh: 32 / 24, em: -1 / 24, family: font.display })} color={c.textStrong}>
          {t("mobile.viewLocation.title", { view: ask.title })}
        </text>
        <text {...body} color={c.foreground} selectable>
          {t("mobile.viewLocation.estimate", { services: IP_LOCATION_SERVICES.join(" / ") })}
        </text>
        <box id="phone-view-location-estimate" role="button" label={t("mobile.viewLocation.useEstimate")} w="full" h={52} radius={14} fill={c.primary} center pressScale={0.98} mt={6} onPress={() => answerViewLocation({ kind: "estimate" })}>
          <text {...look(16, 600)} color={c.primaryForeground}>
            {t("mobile.viewLocation.useEstimate")}
          </text>
        </box>
        <text {...body} color={c.foreground} mt={18} selectable>
          {t("mobile.viewLocation.place", { service: PLACE_SEARCH_SERVICE })}
        </text>
        <Form
          w="full"
          onSubmit={(event) => {
            event.preventDefault();
            void submitPlace();
          }}
        >
          <TextField id="phone-view-location-place" label={t("mobile.viewLocation.placeLabel")} hideLabel placeholder={t("mobile.viewLocation.placeLabel")} value={place} autoComplete="off" onChange={(event) => setPlace(event.target.value)} disabled={busy} />
        </Form>
        {error ? (
          <text {...look(14, 400)} color={c.destructive ?? c.textStrong}>
            {error}
          </text>
        ) : null}
        <box id="phone-view-location-place-use" role="button" label={t("mobile.viewLocation.usePlace")} w="full" h={48} radius={14} border={c.border} center pressScale={0.98} disabled={busy || !place.trim()} onPress={() => void submitPlace()}>
          <text {...look(15, 600)} color={c.textStrong}>
            {t("mobile.viewLocation.usePlace")}
          </text>
        </box>
      </col>
      <col w="full" px={SIDE} pt={8} pb={12} shrink={false}>
        <box id="phone-view-location-decline" role="button" label={t("mobile.viewLocation.decline")} w="full" h={44} center onPress={decline}>
          <text {...look(15, 500)} color={c.mutedForeground}>
            {t("mobile.viewLocation.decline")}
          </text>
        </box>
      </col>
    </col>
  );
}
