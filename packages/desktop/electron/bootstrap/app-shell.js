import { app } from "electron";
import { hasMacPermission } from "../utils/macos-permissions.js";
import path from "path";
import { resolveStellaDataDir } from "./stella-data-dir.js";
import { OverlayWindowController } from "../windows/overlay-window.js";
import { CompanionWindowController } from "../windows/companion-window.js";
import { broadcastCompanionVisibility } from "../ipc/companion-handlers.js";
import { WindowManager } from "../windows/window-manager.js";
import { ViewerWindowController } from "../windows/viewer-windows.js";
import { TrayController } from "../windows/tray-controller.js";
import { configureNotificationActivationHandling } from "../services/notification-service.js";
import { configureStellaSessionPermissions } from "./session-permissions.js";
import { rendererCacheDir, resolveRendererBuildMode, serveRendererSource, } from "../source/renderer-protocol.js";
import { getAllWindows, } from "./context.js";
import { startDeferredStartup } from "./deferred-startup.js";
import { getMainLogger } from "../observability/main-logger.js";
import { noteStartupAppPainted, onceAppPainted } from "../observability/app-paint.js";
import { heldFirstPage, pendingHold, takeRelaunchWindow } from "../services/app-source/update-transition.js";
import { reportReadyWhileHidden } from "../launcher-client.js";
import { pruneRendererCache } from "../source/cache-prune.js";
const STARTUP_APP_PAINT_FALLBACK_MS = 4_000;
const RENDERER_CACHE_PRUNE_DELAY_MS = 5 * 60_000;
const initializeBootstrapLocalState = async (context) => {
    const { config, lifecycle, services, state } = context;
    const stellaDataDir = await resolveStellaDataDir(app, config.stellaAppDir, config.stellaDataDirPath);
    lifecycle.setStellaAppDir(stellaDataDir.stellaAppDir);
    lifecycle.setStellaDataDir(stellaDataDir.statePath);
    state.stellaAppDir = stellaDataDir.stellaAppDir;
    state.stellaDataDirPath = stellaDataDir.statePath;
    state.stellaWorkspacePath = stellaDataDir.workspacePath;
    services.securityPolicyService.setSecurityPolicyPath(path.join(stellaDataDir.statePath, "security_policy.json"));
};
const presentWindow = (context) => {
    const shown = context.state.relaunchWindow;
    context.state.relaunchWindow = null;
    if (shown && shown !== "focused") {
        getMainLogger()?.process("startup.window-kept-back", { shown });
        if (shown === "hidden")
            reportReadyWhileHidden();
        context.state.windowManager.showWindowQuietly(shown);
        return;
    }
    context.state.windowManager.showWindow();
};
const initializeWindowShell = (context) => {
    const { config, lifecycle, services, state } = context;
    const preloadPath = path.join(config.electronDir, "preload.js");
    configureStellaSessionPermissions({
        appPartition: config.sessionPartition,
    });
    const hold = pendingHold(app.getPath("userData"));
    state.pendingUpdateHold = hold;
    state.relaunchWindow = takeRelaunchWindow(app.getPath("userData"));
    state.rendererSource = serveRendererSource({
        partition: config.sessionPartition,
        sourceRoot: config.stellaAppDir,
        mode: resolveRendererBuildMode({
            isInstalledProduct: config.isInstalledProduct,
        }),
        log: (message) => getMainLogger()?.process("renderer.source", { message }),
        firstPage: hold ? (html) => heldFirstPage(html, hold) : undefined,
    });
    const pruneCache = setTimeout(() => {
        const startedAt = Date.now();
        void pruneRendererCache(rendererCacheDir())
            .then((result) => getMainLogger()?.process("renderer.cache-pruned", { ...result, ms: Date.now() - startedAt }))
            .catch(() => undefined);
    }, RENDERER_CACHE_PRUNE_DELAY_MS);
    pruneCache.unref?.();
    configureNotificationActivationHandling(context);
    state.overlayController = new OverlayWindowController({
        setupExternalLinkHandlers: (window) => services.externalLinkService.setupExternalLinkHandlers(window),
        preloadPath,
        sessionPartition: config.sessionPartition,
        electronDir: config.electronDir,
        isQuitting: () => state.isQuitting,
    });
    const viewerWindows = new ViewerWindowController({
        electronDir: config.electronDir,
        getFullWindow: () => state.windowManager?.getFullWindow() ?? null,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
        openExternalUrl: (url) => services.externalLinkService.openUrlFromPage(url),
    });
    services.externalLinkService.setPopupHandler((opener, details) => viewerWindows.handleOpen(opener, details));
    lifecycle.setWindowManager(new WindowManager({
        electronDir: config.electronDir,
        preloadPath,
        sessionPartition: config.sessionPartition,
        externalLinkService: services.externalLinkService,
        isQuitting: () => state.isQuitting,
        onMinimizeFullToTray: () => state.trayController?.notifyMinimizedToTray(),
        holdFullClose: (window) => viewerWindows.holdMainClose(window),
    }));
    state.companionController = new CompanionWindowController({
        setupExternalLinkHandlers: (window) => services.externalLinkService.setupExternalLinkHandlers(window),
        preloadPath,
        sessionPartition: config.sessionPartition,
        electronDir: config.electronDir,
        isQuitting: () => state.isQuitting,
        getStellaDataDir: () => state.stellaDataDirPath,
        onOpenMain: () => state.windowManager?.showWindow(),
        hasMainWindow: () => {
            const full = state.windowManager?.getFullWindow();
            return Boolean(full && !full.isDestroyed());
        },
        onQuit: () => {
            state.isQuitting = true;
            app.quit();
        },
        onVisibleChanged: (visible) => broadcastCompanionVisibility(visible),
    });
    if (process.platform === "win32") {
        const trayController = new TrayController({
            electronDir: config.electronDir,
            onShowWindow: () => state.windowManager?.showWindow(),
            onQuit: () => {
                state.isQuitting = true;
                app.quit();
            },
        });
        trayController.create();
        state.trayController = trayController;
    }
    services.uiStateService.bind({
        broadcastTarget: {
            getAllWindows: () => getAllWindows(context),
        },
    });
};
const finalizeWindowLaunch = (context) => {
    const { config, services, state } = context;
    state.windowManager.createInitialWindows();
    const fullWindow = state.windowManager.getFullWindow();
    let deferredStartupTriggered = false;
    const triggerDeferredStartup = (trigger) => {
        if (deferredStartupTriggered) {
            return;
        }
        deferredStartupTriggered = true;
        getMainLogger()?.process("startup.deferred-startup.trigger", {
            trigger,
            elapsedMs: Math.round(process.uptime() * 1000),
        });
        void startDeferredStartup(context);
    };
    if (fullWindow) {
        fullWindow.webContents.once("did-finish-load", () => {
            getMainLogger()?.process("startup.first-paint", {
                elapsedMs: Math.round(process.uptime() * 1000),
            });
            triggerDeferredStartup("first-paint");
        });
    }
    const transition = state.updateTransition;
    if (fullWindow && transition?.hasPendingHold()) {
        triggerDeferredStartup("update-relaunch");
        void transition.resumeAfterRelaunch(fullWindow);
    }
    else {
        presentWindow(context);
    }
    context.state.processRuntime.setManagedTimeout(() => {
        triggerDeferredStartup("fallback");
    }, config.startupFirstPaintFallbackMs);
    if (process.platform === "darwin") {
        app.on("browser-window-focus", () => {
            if (context.state.isQuitting || !hasMacPermission("accessibility", false)) {
                return;
            }
            services.globalInputHook.start();
        });
    }
};
export const createBootstrapInitialWindows = (context) => {
    const hold = context.state.pendingUpdateHold;
    context.state.windowManager.createInitialWindows(hold ? { backgroundColor: hold.backgroundColor } : undefined);
    const fullWindow = context.state.windowManager.getFullWindow();
    if (fullWindow) {
        onceAppPainted(fullWindow.webContents, () => {
            getMainLogger()?.process("startup.first-app-paint", {
                elapsedMs: Math.round(process.uptime() * 1000),
            });
            noteStartupAppPainted();
        });
    }
    setTimeout(noteStartupAppPainted, STARTUP_APP_PAINT_FALLBACK_MS).unref?.();
    if (hold && fullWindow) {
        let raised = false;
        const raise = (shownWith) => {
            if (raised || fullWindow.isDestroyed())
                return;
            raised = true;
            getMainLogger()?.process("startup.window-shown", {
                shownWith,
                elapsedMs: Math.round(process.uptime() * 1000),
            });
            presentWindow(context);
        };
        fullWindow.once("ready-to-show", () => raise("first-page"));
        setTimeout(() => raise("timeout"), 800);
    }
    getMainLogger()?.process("startup.window-created", {
        elapsedMs: Math.round(process.uptime() * 1000),
    });
};
export const prepareBootstrapAppShell = async (context) => {
    await initializeBootstrapLocalState(context);
    initializeWindowShell(context);
};
export const launchBootstrapAppShell = (context) => {
    finalizeWindowLaunch(context);
};
