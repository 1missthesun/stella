import { memo } from "react";
import { Dialog, DialogCloseButton, DialogContent } from "../../kit/compat";
import { lazyScreen, useLazyReady } from "../../kit/lazy";
import { useWhatsNewOpen, whatsNewDialog } from "@/features/whats-new/whats-new-store";
import { useWhatsNew } from "./whats-new.styles";

const ReleaseHistory = lazyScreen(() => import("./ReleaseHistory"), (module) => module.ReleaseHistory);

/** desktop-ui's `WhatsNewDialogHost`: the release history (a rail of days, the chosen day's releases together). */
export const WhatsNewDialogHost = memo(function WhatsNewDialogHost() {
  const s = useWhatsNew();
  const open = useWhatsNewOpen();
  const ready = useLazyReady(open, ReleaseHistory);
  if (!open || !ready) return null;
  return (
    <Dialog open onOpenChange={(next) => whatsNewDialog.setOpen(next)}>
      <DialogContent size="page" {...s.whatsNewDialog} aria-describedby={undefined}>
        <DialogCloseButton {...s.whatsNewDialogClose} />
        <ReleaseHistory />
      </DialogContent>
    </Dialog>
  );
});
