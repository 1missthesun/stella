import { minimizedTray } from "../dock/minimized-tray-store";

/** Opens the Email page from the Inbox, at `itemId` when it's about one email (the phone goes to that item; desktop opens the page). */
export function openEmail(_itemId?: string): void {
  minimizedTray.openSection("email");
}
