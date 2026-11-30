import { app } from "../host/platform/index.ts";
import { configureDevHarnessProtectedStorage } from "./bootstrap/dev-harness-protected-storage.js";
import { registerRendererScheme } from "./source/renderer-protocol.js";
import { configureBrowserBridgeNamespace } from "./services/stella-browser-bridge-namespace.js";

configureBrowserBridgeNamespace({ isPackaged: app.isPackaged });

registerRendererScheme();
configureDevHarnessProtectedStorage({
  isPackaged: app.isPackaged,
});

const main = async () => {
  const { bootstrapMainProcess } = await import("./bootstrap.js");
  bootstrapMainProcess();
};

void main().catch(async (error) => {
  console.error(error);
  try {
    const { reportStartupFailure } = await import("./launcher-client.js");
    const message = error instanceof Error ? error.message : String(error);
    await reportStartupFailure(message.split("\n")[0] || "Stella hit an error while starting.");
  } catch {}
  app.exit(1);
});
