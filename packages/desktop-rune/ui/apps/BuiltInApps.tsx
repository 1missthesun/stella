import { minimizedTray } from "@/shell/dock/minimized-tray-store";
import { useEmailFeature } from "@/features/email/email-feature";
import { useT } from "@/shared/i18n";
import { Icon } from "../kit";
import { Press, T, tx } from "../kit/compat";
import { useAppsSection } from "../global/shared/apps-section.styles";
import { useTopInset } from "../shell/top-inset";
import { BUILT_IN_APPS } from "./built-in-apps";

/** Apps' first group: the apps that come with Stella. */
export function BuiltInApps() {
  const t = useT();
  const s = useAppsSection();
  const inset = useTopInset();
  const emailOn = useEmailFeature();
  const apps = BUILT_IN_APPS.filter((app) => app.section !== "email" || emailOn);
  return (
    <col id="apps-built-in" w="full" {...s.cloudAppsLibrary} pt={(s.cloudAppsLibrary.pt ?? 0) + inset}>
      <row {...s.cloudAppsLibraryHeading}>
        <T {...tx(s.cloudAppsLibraryHeading)}>{t("app.apps.builtIn.heading")}</T>
      </row>
      <col {...s.appsSectionGrid} {...s.cloudAppsLibraryGrid}>
        {apps.map((app) => (
          <row {...s.appsSectionCard} key={app.section}>
            <Press id={`apps-built-in-${app.section}`} text={tx(s.appsSectionCard)} {...s.appsSectionCardOpen} onPress={() => minimizedTray.openSection(app.section)}>
              <Icon icon={app.icon} size={16} strokeWidth={1.7} color={s.appsSectionCardIcon.color} />
              <T {...tx(s.appsSectionCard, s.appsSectionCardOpen)} {...s.appsSectionCardLabel}>{t(app.labelKey)}</T>
            </Press>
          </row>
        ))}
      </col>
    </col>
  );
}
