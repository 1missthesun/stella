// The phone's stand-in for the desktop's plans and usage dialog: whatever asks for it (a usage
// limit, a model the plan doesn't include) opens the account drawer's Subscription page instead,
// which follows the App Store storefront (ui/phone/account/SubscriptionPage.tsx).
import { useEffect } from "react";
import { planUsageDialog, usePlanUsageDialogOpen } from "@/global/billing/plan-usage-dialog-store";
import { openAccountPage } from "../../../../../ui/phone/nav";

export function PlanUsageDialogHost() {
  const open = usePlanUsageDialogOpen();
  useEffect(() => {
    if (!open) return;
    planUsageDialog.consumeFocusPlans();
    planUsageDialog.close();
    openAccountPage("subscription");
  }, [open]);
  return null;
}
