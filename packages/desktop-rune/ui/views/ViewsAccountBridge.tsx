// Tells the views host which account is signed in, from anywhere in the app (not only while a chat
// is open): views keep each account's saved values apart, so a switch must reach the host before
// the new account's backend carries any view's changes. With no one signed in, views keep their
// values and live data in this computer's own store, which its paired devices read too.
import { useEffect } from "react";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { backendClient } from "@/platform/backend/backend-client";
import { useLocalOwnerMode } from "@/platform/backend/use-backend-view";
import { setViewDriveClient } from "./view-drive";

/** The scope this computer's own store keeps views' values under while no one is signed in. */
const LOCAL_OWNER_SCOPE = "local-owner";

export function ViewsAccountBridge() {
  const { hasSession, isLoading, cacheScope } = useAuthSessionState();
  const local = useLocalOwnerMode();
  useEffect(() => {
    if (isLoading) return;
    const owned = hasSession || local;
    globalThis.stella.views?.connectBackend?.(owned ? backendClient : null, hasSession ? cacheScope : local ? LOCAL_OWNER_SCOPE : null);
    setViewDriveClient(hasSession ? backendClient : null);
  }, [hasSession, isLoading, cacheScope, local]);
  return null;
}
