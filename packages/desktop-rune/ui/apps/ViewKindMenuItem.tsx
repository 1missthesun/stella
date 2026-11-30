// "Add to Apps" / "Remove from Apps" for the view open in the viewer, in its More menu: moves the
// view between the Apps and Views tabs of the Apps section on every device (view-kind.ts). Shown
// once the view is in the account's view index.
import { useT } from "@/shared/i18n";
import { MenuItem } from "../kit";
import { useViewId } from "../shell/display/canvas-tab/CanvasShareBar";
import { useViewKindIcon } from "./ViewsLibrary";
import { setViewKind, useIndexedView, viewKindOf } from "./view-kind";

export function ViewKindMenuItem({ filePath }: { filePath: string }) {
  const t = useT();
  const view = useIndexedView(useViewId(filePath));
  const isApp = view ? viewKindOf(view) === "app" : false;
  const icon = useViewKindIcon(isApp);
  if (!view) return null;
  return (
    <MenuItem icon={icon} onSelect={() => void setViewKind(view, isApp ? "view" : "app")}>
      {t(isApp ? "app.apps.removeView" : "app.apps.addToApps")}
    </MenuItem>
  );
}
