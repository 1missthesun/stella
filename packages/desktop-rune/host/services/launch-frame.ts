// The main window's first frame: the launch screen, committed as soon as the host runs, so the
// window never sits empty while Electron main's services boot and the UI loads (seconds on a slow
// PC). The app's first commit replaces it with LaunchSplash, drawn by the same `launchMark`.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createElement as h, type ReactNode } from "react";
import { resolveRuntimeStatePath } from "@stella/node-shared/home/stella-paths";
import type { engine as hostEngine } from "../bridge";
import { LAUNCH_COLORS, launchMark } from "../../ui/shell/launch-mark";
import { SHELL_TOPBAR_HEIGHT } from "../../ui/shell/metrics";

const MONA_SANS = join(import.meta.dir, "../../ui/theme/fonts/mona-sans.ttf");
/** How long the frame waits for its font and theme before drawing with what it has. */
const SETTLE_MS = 250;

const readUiState = async (): Promise<Record<string, string>> => {
  try {
    const parsed = JSON.parse(await readFile(join(resolveRuntimeStatePath(), "ui-state.json"), "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
};

/** Dark or light as the theme will resolve it (stella-boot.js's rule), from the saved choice and the system's. */
const resolveDark = (state: Record<string, string>, systemDark: boolean): boolean => {
  const theme = state["stella-theme-id"];
  if (theme === "noir" || theme === "dark") return true;
  if (theme === "pearl" || theme === "light") return false;
  const mode = state["stella-color-mode"] ?? (state["stella-onboarding-complete"] === "true" ? "dark" : "system");
  return mode === "system" ? systemDark : mode !== "light";
};

const within = <T>(promise: Promise<T>, fallback: T): Promise<T> =>
  Promise.race([promise.catch(() => fallback), new Promise<T>((resolve) => setTimeout(() => resolve(fallback), SETTLE_MS))]);

/** The `<window id="main">` showing the launch screen in the theme the app will open in. */
export async function launchFrame(engine: typeof hostEngine): Promise<ReactNode> {
  const [state, systemDark] = await Promise.all([
    within(readUiState(), {}),
    within(engine.appearance.get().then((a) => a.dark), true),
    within(engine.fonts({ files: [MONA_SANS] }), null),
  ]);
  const dark = resolveDark(state, systemDark);
  const c = dark ? LAUNCH_COLORS.dark : LAUNCH_COLORS.light;
  return h(
    "window",
    {
      id: "main",
      dark,
      titlebar: SHELL_TOPBAR_HEIGHT,
      trafficLights: process.platform === "darwin" ? [18, 20] : undefined,
    },
    h("col", { w: "full", h: "full", center: true, fill: c.bg, label: "Stella" }, launchMark(c.fg)),
  );
}
