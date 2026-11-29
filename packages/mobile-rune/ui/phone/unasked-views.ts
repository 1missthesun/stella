import { useLayoutEffect } from "react";
import { onEngineEvent } from "../../../desktop-rune/host/bridge";
import { fileViewer, useFileViewer } from "@/features/workspace-display/file-viewer-store";
import { useDisplayTabList } from "@/features/workspace-display/tab-store";
import { isViewFile } from "../../../desktop-rune/ui/views/ViewTabContent";

// A Stella View opens in the same full-bleed viewer as every other file (desktop-rune
// PhoneFullscreenViewer): one chrome, one composer. A view the viewer opens on its own (restoring
// what was open at launch, or an agent's) is let go, so the person stays where they are.

/** When the person last pressed anything: a view the viewer opens soon after was opened by them. */
let lastPress = -Infinity;
onEngineEvent("ev", (e) => {
  if (e.e === "press") lastPress = performance.now();
});
/** How soon after a press a view opening counts as the person's (the Apps list reads the view's newest version first). */
const OPENED_WITHIN_MS = 15_000;

export function useDropUnaskedViews() {
  const { fileId } = useFileViewer();
  const { tabs } = useDisplayTabList();
  useLayoutEffect(() => {
    if (!fileId) return;
    const payload = tabs.find((t) => t.id === fileId)?.payload;
    if (payload?.kind !== "canvas-html" || !isViewFile(payload.filePath)) return;
    if (performance.now() - lastPress < OPENED_WITHIN_MS) return;
    fileViewer.closeItem(fileId);
    // The press that opened it may still be on its way to its listeners: heard by now, it was theirs.
    const at = performance.now();
    setTimeout(() => {
      if (at - lastPress < OPENED_WITHIN_MS) fileViewer.open(fileId);
    }, 0);
  }, [fileId, tabs]);
}
