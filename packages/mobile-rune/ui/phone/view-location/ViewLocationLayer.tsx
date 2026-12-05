import { useState } from "react";
import { useT } from "@/shared/i18n";
import { I18nProviderBase } from "@/shared/i18n/I18nProvider";
import { Form, TextField } from "../../../../desktop-rune/ui/kit/compat";
import { font, look, ThemeProvider, useTokens } from "../../../../desktop-rune/ui/theme";
import { usePhoneInsets } from "../insets";
import { PrimaryButton } from "../kit";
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
        <box w="full" mt={6}>
          <PrimaryButton id="phone-view-location-estimate" label={t("mobile.viewLocation.useEstimate")} onPress={() => answerViewLocation({ kind: "estimate" })} />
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
        <PrimaryButton id="phone-view-location-place-use" variant="secondary" label={t("mobile.viewLocation.usePlace")} busy={busy} disabled={busy || !place.trim()} onPress={() => void submitPlace()} />
      </col>
      <col w="full" px={SIDE} pt={8} pb={12} shrink={false}>
        <PrimaryButton id="phone-view-location-decline" variant="ghost" label={t("mobile.viewLocation.decline")} onPress={decline} />
      </col>
    </col>
  );
}
