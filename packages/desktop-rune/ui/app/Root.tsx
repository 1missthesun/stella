import { useEffect } from "react";
import { HostWindows } from "../host/HostWindows";
import { PopupMenus } from "../host/PopupMenus";
import type { WindowSnapshot } from "../../host/platform/browser-window";
import { SHELL_TOPBAR_HEIGHT } from "../shell/metrics";
import { useScopedWindowKeyProps, useWindowKeyProps } from "../shell/window-keys";
import { useNativeFontSmoothingEnabled } from "@/shared/lib/native-font-smoothing";
import { useInterfacePreferences } from "@/shared/lib/interface-preferences";
import { engine } from "../kit/engine";
import { FullWindow } from "./FullWindow";
import { AuxWindow } from "./AuxWindow";

const isMac = process.platform === "darwin";

const renderApp = (w: WindowSnapshot) => (w.mode === "full" ? <FullWindow /> : <AuxWindow snapshot={w} />);

const isViewerWindow = (w: WindowSnapshot) => w.frameName?.startsWith("stella-viewer-") ?? false;

/** Hands Stella's Reduce motion setting to the engine, which applies it to every window: Rune reads only the system's. */
function useEngineReduceMotion() {
  const { reduceMotion } = useInterfacePreferences();
  useEffect(() => {
    engine.reduceMotion(reduceMotion);
  }, [reduceMotion]);
}

/** Every window Electron main keeps open: the full shell, companion, overlay and web windows. Detached viewers are drawn by the workspace stage. */
export function Root() {
  useEngineReduceMotion();
  const windowKeys = useWindowKeyProps();
  const auxKeys = useScopedWindowKeyProps();
  const fontSmoothing = useNativeFontSmoothingEnabled() ? "antialiased" : "subpixel-antialiased";
  if (!stella.host) {
    return (
      <window id="main" fontSmoothing={fontSmoothing} {...windowKeys}>
        <FullWindow />
        <PopupMenus windowId="main" />
      </window>
    );
  }
  return <HostWindows renderApp={renderApp} chrome={(w) => (w.mode === "full" ? { titlebar: SHELL_TOPBAR_HEIGHT, trafficLights: isMac ? [16, 13] : undefined, fontSmoothing, ...windowKeys } : { fontSmoothing, ...auxKeys(w.id) })} skip={isViewerWindow} />;
}
