import { useState } from "react";
import { useT } from "@/shared/i18n";
import { SettingsToggleCard } from "@/settings/tabs/settings-toggle-card";
import { useUpkeepChoice } from "./use-upkeep-choice";

/** Settings › Privacy: Computer cleanup and Memory upkeep on or off, the same choice the one-time question asks. */
export function UpkeepSettingsCard() {
  const t = useT();
  const { choice, loading, answer } = useUpkeepChoice();
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const change = (next: boolean) => {
    setPending(next);
    setError(null);
    void answer(next ? "on" : "off")
      .catch(() => setError(t("settings.upkeep.error")))
      .finally(() => setPending(null));
  };
  return (
    <SettingsToggleCard
      titleKey="settings.upkeep.title"
      description={t("settings.upkeep.description")}
      error={error}
      checked={pending ?? choice === "on"}
      disabled={loading || pending !== null}
      onChange={change}
    />
  );
}
