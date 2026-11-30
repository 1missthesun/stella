// Boots the main services (main/) inside the host. The entry's top level runs before `ready`,
// as the services expect.

import { readFileSync } from "node:fs";
import path from "node:path";
import { app } from "../platform/app";
import { installFdSockets } from "../platform/fd-socket";
import { refreshDisplays } from "../platform/screen";
import { attachEngine, engine, onEngine } from "../platform/engine";
import { nativeTheme } from "../platform/native";
import { applyUiEnv } from "./ui-env";
import { applyRuneProcessEnv } from "./process-env";
import { bootMark } from "./boot-trace";

export const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");

export type MainBootOptions = {
  /** The engine bridge module (host/bridge.ts); absent when the host runs headless. */
  bridge?: Parameters<typeof attachEngine>[0];
  /** Ends the whole app: the host tells the engine to quit, then exits. */
  exit(code: number): void;
};

export async function bootMain(options: MainBootOptions): Promise<void> {
  const started = performance.now();
  if (options.bridge) attachEngine(options.bridge);
  const rootPackage = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { version?: string };
  app.configure({ appPath: REPO_ROOT, version: rootPackage.version });
  app.hooks.exit = options.exit;
  applyUiEnv();
  applyRuneProcessEnv();
  installFdSockets();
  bootMark("main-env");

  const live = engine();
  if (live) {
    const settled = Promise.all([
      refreshDisplays(),
      live.appearance.get().then((a) => nativeTheme.setSystemAppearance(a.dark)).catch(() => {}),
    ]);
    const timedOut = await Promise.race([settled.then(() => false), Bun.sleep(3000).then(() => true)]);
    if (timedOut) console.error("[host] the engine did not answer displays/appearance within 3 s; booting with defaults");
  }
  onEngine("appearance", (a) => nativeTheme.setSystemAppearance(a.dark));

  bootMark("engine-settled");
  await import("../../main/main.ts");
  bootMark("main-entry-imported");
  // Main has settled userData by now; WebView2 would otherwise keep page data beside the engine
  // binary, which every engine update replaces.
  if (live && process.platform === "win32") void live.webview.dataDir(path.join(app.getPath("userData"), "WebView2")).catch(() => {});
  await new Promise((resolve) => setImmediate(resolve));
  app.markReady();
  console.error(`[host] main evaluated in ${(performance.now() - started).toFixed(0)} ms`);
}
