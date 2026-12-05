// Quitting ends what the app started. A terminate or interrupt runs main's own quit (its before-quit
// and will-quit cleanups), and quitting asks the runtime worker to quit with the app instead of
// idling 10 s for a client that isn't coming back; a relaunch keeps it for the next process.

import { constants, openSync } from "node:fs";
import { app } from "../platform/app";
import { stopAllChromium } from "../platform/chromium";
import { mainContext } from "./main-context";

const SIGNAL_QUIT_DEADLINE_MS = 8_000;
const RUNTIME_EXIT_TIMEOUT_MS = 3_000;

type Runner = { stop(options: { shutdownRuntime?: boolean; quit?: boolean; exitTimeoutMs?: number }): Promise<void> };

export function installQuitHandling() {
  const state = mainContext()?.state as { processRuntime?: { registerCleanup(phase: string, key: string, run: () => Promise<void>): void }; stellaHostRunner?: Runner | null } | undefined;
  state?.processRuntime?.registerCleanup("before-quit", "rune-runtime-quit", async () => {
    const { isRelaunching } = require("../../main/launcher-client.ts") as { isRelaunching(): boolean };
    if (isRelaunching()) return;
    await state.stellaHostRunner?.stop({ shutdownRuntime: true, quit: true, exitTimeoutMs: RUNTIME_EXIT_TIMEOUT_MS });
  });

  app.on("will-quit", () => stopAllChromium());

  let signalled = false;
  const quitNow = () => {
    if (signalled) return;
    signalled = true;
    setTimeout(() => process.exit(0), SIGNAL_QUIT_DEADLINE_MS).unref();
    // A signal means the engine (or the launcher through it) is already ending: once main's quit
    // is done the host exits at once instead of waiting for the engine to end it.
    const engineExit = app.hooks.exit;
    app.hooks.exit = (code) => {
      engineExit(code);
      process.exit(code);
    };
    app.quit();
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, quitNow);
  const lifeline = process.env.STELLA_RUNE_LIFELINE;
  if (lifeline && process.platform !== "win32" && !watchingLifeline) {
    watchingLifeline = true;
    void watchLifeline(lifeline, quitNow);
  }
}

let watchingLifeline = false;

/**
 * A test or draft copy's lifeline (scripts/session.ts): a pipe only the run's warden holds open for writing, for as
 * long as the task or terminal that started the copy lives. It ends when the warden does, however it ends (its owner
 * gone, a stop, a kill), and the copy quits as a terminate would quit it. Opened without waiting: a warden already
 * gone leaves no writer, and the read ends at once.
 */
async function watchLifeline(file: string, quit: () => void) {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    for await (const _ of Bun.file(fd).stream()) {
      // The warden never writes: anything here is only waited past.
    }
  } catch (error) {
    console.error(`[quit] the run's lifeline (${file}) failed: ${(error as Error).message}`);
  }
  console.error("[quit] the run's warden is gone (its task, terminal or stop ended it): quitting");
  quit();
}
