import { useCallback } from "react";
import { openSignOutDialog } from "@/global/auth/SignOutDialog";
import { SettingsScreen, type SettingsTab } from "@/global/settings/SettingsView";
import { useNavigate, useSearch } from "../../../app/route-store";

/** desktop-ui's `SettingsApp`: the settings screen, its tab in the route's search. */
export function SettingsApp() {
  const navigate = useNavigate();
  const search = useSearch<{ tab?: SettingsTab }>();

  const handleSignOut = useCallback(() => {
    void navigate({ to: "/chat" });
    openSignOutDialog();
  }, [navigate]);

  const handleActiveTabChange = useCallback(
    (tab: SettingsTab) => {
      void navigate({ to: "/settings", search: { tab }, replace: true });
    },
    [navigate],
  );

  return <SettingsScreen activeTab={search.tab} onActiveTabChange={handleActiveTabChange} onSignOut={handleSignOut} />;
}
