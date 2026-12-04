import type { SidebarSection } from "@/features/workspace-display/sidebar-sections";
import { Icons, type IconData } from "../../../../../desktop-rune/ui/kit";

// Phone stand-in for `desktop-rune/ui/apps/built-in-apps.ts`: Music and Meetings are desktop
// stage apps (the desktop engine's audio and meeting capture), so the phone lists only Email.

export type BuiltInApp = { section: SidebarSection; labelKey: string; icon: IconData };

export const BUILT_IN_APPS: readonly BuiltInApp[] = [{ section: "email", labelKey: "app.apps.builtIn.email", icon: Icons.stella.Mail }];
