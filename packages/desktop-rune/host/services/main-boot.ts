// Boots the main services (main/) inside the host. The entry's top level runs before `ready`,
// as the services expect.

import { readFileSync } from "node:fs";
import path from "node:path";
import { app } from "../platform/app";
import { installFdSockets } from "../platform/fd-socket";
import { refreshDisplays } from "../platform/screen";
import { attachEngine, engine } from "../platform/engine";
import { nativeTheme } from "../platform/native";
import { applyUiEnv } from "./ui-env";
import { applyRuneProcessEnv } from "./process-env";
import { bootMark } from "./boot-trace";
import { resetBootstrapReady, waitBootstrapReady } from "./main-context";
import { currentHostScope, runInHostScope } from "../kernel/host-scope";
import type { HostHandover } from "../kernel/handover";

export const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");

export type MainBootOptions = {
  /** The engine bridge module (host/bridge.ts); absent when the host runs headless. */
  bridge?: Parameters<typeof attachEngine>[0];
  /** Ends the whole app: the host tells the engine to quit, then exits. */
  exit(code: number): void;
  /** Present when adopting a live process during a zero-restart host+main hot swap. */
  handover?: HostHandover | null;
};

export async function bootMain(options: MainBootOptions): Promise<void> {
  const started = performance.now();
  const bootScope = currentHostScope();
  const isSwap = Boolean(options.handover);
  if (options.bridge) attachEngine(options.bridge);
  const rootPackage = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { version?: string };
  app.configure({ appPath: REPO_ROOT, version: rootPackage.version });
  app.hooks.exit = options.exit;
  applyUiEnv();
  applyRuneProcessEnv();
  if (!isSwap) {
    installFdSockets();
    bootMark("main-env");

    const live = engine();
    if (live) {
      const settled = Promise.all([
        refreshDisplays(),
        live.appearance.get().then((a) => nativeTheme.setSystemAppearance(a)).catch(() => {}),
      ]);
      const timedOut = await Promise.race([settled.then(() => false), Bun.sleep(3000).then(() => true)]);
      if (timedOut) console.error("[host] the engine did not answer displays/appearance within 3 s; booting with defaults");
    }
    bootMark("engine-settled");
  }

  const ready = resetBootstrapReady(options.handover ?? null);
  await runInHostScope(bootScope, () => import("../../main/main.ts"));
  if (!isSwap) bootMark("main-entry-imported");
  await new Promise((resolve) => setImmediate(resolve));
  await runInHostScope(bootScope, async () => {
    if (!app.isReady()) app.markReady();
    await ready;
  });
  console.error(`[host] main ${isSwap ? "swapped" : "evaluated"} in ${(performance.now() - started).toFixed(0)} ms`);
}
