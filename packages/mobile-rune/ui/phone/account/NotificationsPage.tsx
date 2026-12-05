// Android notification permission belongs to this installation; the server determines ask urgency.
import { useEffect, useState } from "react";
import { useT } from "@/shared/i18n";
import { NavRow } from "../kit";
import { phoneRequest } from "../../native/app";
import { useAppVisible } from "../../saved-values/visible";
import { tapLight } from "../kit";

export function AndroidPermissionRow() {
  const t = useT();
  const visible = useAppVisible();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    void phoneRequest<{ status: string }>("push.status").then(({ status }) => {
      if (current) setAllowed(status === "granted");
    }).catch(() => undefined);
    return () => { current = false; };
  }, [visible]);
  return <NavRow label={t("mobile.settings.pushToggleLabel")} external trailing={allowed === null ? undefined : t(allowed ? "settings.motion.reduceMotion.on" : "settings.motion.reduceMotion.off")} onPress={() => { tapLight(); void phoneRequest("push.openSettings").catch(() => undefined); }} />;
}
