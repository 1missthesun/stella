import { createStellaBrowserBridgeResource } from "../process-resources/browser-bridge-resource.js";
import { broadcastStellaBrowserBridgeStatus, getAllWindows, } from "./context.js";
import { browserExtensionClientsChanged } from "../api/events.js";
export const startStellaBrowserBridge = (context) => {
    if (context.state.stellaBrowserBridgeService) {
        context.state.stellaBrowserBridgeService.start();
        return;
    }
    const service = createStellaBrowserBridgeResource({
        stellaAppDir: context.config.stellaAppDir,
        stellaDataDir: context.state.stellaDataDirPath ?? context.config.stellaDataDirPath,
        processRuntime: context.state.processRuntime,
        onStatus: (status) => {
            broadcastStellaBrowserBridgeStatus(context, status);
        },
        onExtensionLinkChanged: (link) => {
            context.state.inAppBrowserService?.noteExtensionLink(link.connected);
            browserExtensionClientsChanged.broadcast(getAllWindows(context), link.clients);
        },
    });
    context.state.stellaBrowserBridgeService = service;
    service.start();
};
