import { SettingsCard, SettingsRow } from "../../settings/parts";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, T, showToast } from "../../kit/compat";
import { Button } from "../../kit";
import { useSettings } from "../../settings/settings.styles";
import { SettingsCardTitle } from "../../settings/settings-card-targets";
import { useState } from "react";
import { useAuthState } from "@/global/auth/BackendAuthProvider";
import { useT } from "@/shared/i18n";
import { useCloudBrowserActions } from "@/features/cloud/use-cloud-browser-interactions";

function CloudBrowserDataCardImpl() {
  const s = useSettings();
  const t = useT();
  const { resetProfile } = useCloudBrowserActions();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const reset = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await resetProfile();
      setConfirming(false);
      showToast({
        title: t("cloudBrowser.settings.resetComplete"),
        variant: "success",
      });
    } catch {
      showToast({
        title: t("cloudBrowser.settings.resetFailed"),
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsCard>
        <SettingsRow>
          <col {...s.settingsRowInfo}>
            <SettingsCardTitle titleKey="cloudBrowser.settings.title" variant="row" />
            <T w="full" {...s.settingsRowSublabel}>
              {t("cloudBrowser.settings.description")}
            </T>
          </col>
          <row {...s.settingsRowControl}>
            <Button variant="danger" size="sm" disabled={busy} onPress={() => setConfirming(true)}>{busy
                ? t("cloudBrowser.settings.resetting")
                : t("cloudBrowser.settings.reset")}</Button>
          </row>
        </SettingsRow>
      </SettingsCard>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("cloudBrowser.settings.confirmTitle")}</DialogTitle>
            <DialogDescription>
              {t("cloudBrowser.settings.confirmBody")}
            </DialogDescription>
          </DialogHeader>
          <row justify="end" gap={8} mt={20}>
            <Button size="lg" disabled={busy} onPress={() => setConfirming(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" size="lg" disabled={busy} onPress={() => void reset()}>{busy
                ? t("cloudBrowser.settings.resetting")
                : t("cloudBrowser.settings.reset")}</Button>
          </row>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function CloudBrowserDataCard() {
  const { isAuthenticated } = useAuthState();
  return isAuthenticated ? <CloudBrowserDataCardImpl /> : null;
}
