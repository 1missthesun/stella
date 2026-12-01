import { useCallback } from "react";
import { HostWindows } from "../host/HostWindows";
import { PopupMenus } from "../host/PopupMenus";
import type { WindowSnapshot } from "../../host/electron/browser-window";
import { SHELL_TOPBAR_HEIGHT } from "../shell/metrics";
import { useScopedWindowKeyProps, useWindowKeyProps } from "../shell/window-keys";
import { useWindowDarkMode } from "../theme";
import { useNativeFontSmoothingEnabled } from "@/shared/lib/native-font-smoothing";
import { FullWindow } from "./FullWindow";
import { AuxWindow } from "./AuxWindow";

const isMac = process.platform === "darwin";

const renderApp = (w: WindowSnapshot) => (w.mode === "full" ? <FullWindow /> : <AuxWindow snapshot={w} />);

const isViewerWindow = (w: WindowSnapshot) => w.frameName?.startsWith("stella-viewer-") ?? false;

/** Every window Electron main keeps open: the full shell, companion, overlay and web windows. Detached viewers are drawn by the workspace stage. */
export function Root() {
  const windowKeys = useWindowKeyProps();
  const auxKeys = useScopedWindowKeyProps();
  const dark = useWindowDarkMode();
  const fontSmoothing = useNativeFontSmoothingEnabled() ? ("antialiased" as const) : ("subpixel-antialiased" as const);
  const chrome = useCallback(
    (w: WindowSnapshot) =>
      w.mode === "full"
        ? { titlebar: SHELL_TOPBAR_HEIGHT, trafficLights: isMac ? ([16, 11] as [number, number]) : undefined, dark, fontSmoothing, ...windowKeys }
        : { dark, fontSmoothing, ...auxKeys(w.id) },
    [auxKeys, dark, fontSmoothing, windowKeys],
  );
  if (!stella.host) {
    return (
      <window id="main" dark={dark} fontSmoothing={fontSmoothing} {...windowKeys}>
        <FullWindow />
        <PopupMenus windowId="main" />
      </window>
    );
  }
  return <HostWindows renderApp={renderApp} chrome={chrome} skip={isViewerWindow} />;
}
