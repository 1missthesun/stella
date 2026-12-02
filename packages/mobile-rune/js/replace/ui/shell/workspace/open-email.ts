import { phoneNav } from "../../../../../ui/phone/nav";
import { emailTarget } from "../../../../../ui/phone/pages/email/email-target";

// Phone stand-in for `desktop-rune/ui/shell/workspace/open-email.ts`: the phone has no stage
// sections, and Email is a page over the Apps tab (ui/phone/pages/AppsPage.tsx).

/** Opens Apps › Email from the Inbox, expanded and scrolled to `itemId` when it's about one email. */
export function openEmail(itemId?: string): void {
  emailTarget.open(itemId ?? null);
  phoneNav.selectTab("apps");
}
