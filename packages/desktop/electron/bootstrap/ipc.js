import { configureRuntimeAppServices } from "../services/runtime-app-services.js";
import { registerAgentHandlers } from "../ipc/agent-handlers.js";
import { registerRuntimeAvailabilityBridge } from "../ipc/runtime-availability-bridge.js";
import { registerBrowserHandlers } from "../ipc/browser-handlers.js";
import { registerInAppBrowserHandlers } from "../ipc/in-app-browser-handlers.js";
import { registerRemoteExecutionConsentHandlers } from "../ipc/remote-execution-consent-handlers.js";
import { registerCaptureHandlers } from "../ipc/capture-handlers.js";
import { registerCloudHomeSyncHandlers } from "../ipc/cloud-home-sync-handlers.js";
import { registerMemorySyncHandlers } from "../ipc/memory-sync-handlers.js";
import { registerMeetingCaptureHandlers } from "../ipc/meeting-capture-handlers.js";
import { registerDisplayHandlers } from "../ipc/display-handlers.js";
import { registerLocalChatHandlers } from "../ipc/local-chat-handlers.js";
import { registerNativeIntegrationHandlers } from "../ipc/native-integration-handlers.js";
import { app, BrowserWindow, powerMonitor, shell } from "electron";
import { toggleRealtimeVoice, } from "../services/realtime-voice-control.js";
import { WakewordService } from "../services/wakeword-service.js";
import { loadLocalPreferences, updateLocalPreferences, } from "@stella/node-shared/preferences/local-preferences";
import { IPC_APP_SOURCE_STATE, IPC_BROWSER_VIEW_STATE, IPC_PREFERENCES_GET_WAKE_WORD, IPC_PREFERENCES_SET_WAKE_WORD, IPC_PREFERENCES_WAKE_WORD_CHANGED, } from "@stella/contracts/desktop/ipc-channels";
import { registerOfficePreviewHandlers } from "../ipc/office-preview-handlers.js";
import { registerChatEvidenceHandlers } from "../ipc/chat-evidence-handlers.js";
import { createCloudConversationFileGrants } from "../services/cloud-conversation-file-grants.js";
import { createDeviceFileLocator } from "../services/device-file-locator.js";
import { createPeerDeviceFiles } from "../services/peer-device-files.js";
import { setDeviceMediaSource, setPeerMediaSource } from "../source/media-protocol.js";
import { registerScheduleHandlers } from "../ipc/schedule-handlers.js";
import { registerThemeHandlers } from "../ipc/theme-handlers.js";
import { registerWebsiteHandlers } from "../ipc/website-handlers.js";
import { registerSystemHandlers, setPreventComputerSleep, } from "../ipc/system-handlers.js";
import { registerExternalOpenerHandlers } from "../ipc/external-opener-handlers.js";
import { registerUiHandlers } from "../ipc/ui-handlers.js";
import { registerChatAlertHandlers } from "../ipc/chat-alert-handlers.js";
import { registerAnonymousCountsHandlers } from "../ipc/anonymous-counts-handlers.js";
import { registerUiStateKvHandlers } from "../ipc/ui-state-handlers.js";
import { registerVoiceHandlers } from "../ipc/voice-handlers.js";
import { registerDictationHandlers } from "../ipc/dictation-handlers.js";
import { registerShowStellaHandlers } from "../ipc/show-stella-handlers.js";
import { registerCompanionHandlers } from "../ipc/companion-handlers.js";
import { clearPendingRemoteExecutionRequest, getAllWindows, pendingRemoteExecutionRequest, } from "./context.js";
import { startStellaBrowserBridge, } from "./aux-runtime.js";
import { getBrowserBridgeNamespace } from "../services/stella-browser-bridge-namespace.js";
import { isBrowserBridgeEagerStartWorthwhile, isStellaBrowserBridgeBinaryInstalled, isStellaExtensionInstalled, } from "../services/stella-browser-bridge-service.js";
import { InAppBrowserService } from "../services/in-app-browser-service.js";
import { InAppBrowserCdpAdapter } from "../services/in-app-browser-cdp-adapter.js";
import { InAppBrowserBootstrapServer } from "../services/in-app-browser-bootstrap-server.js";
import { STELLA_BROWSER_EXTENSION_STORE_URL } from "@stella/contracts/browser-extension";
import { formatAgentMessage } from "@stella/contracts/agent-directory";
import { scheduleGlobalInputHooksAfterAppReady } from "./global-input-hooks.js";
import { randomUUID } from "crypto";
import { startOfficePreviewBridge } from "./office-preview-bridge.js";
import { loadStellaDeviceId, loadStellaDeviceSigner } from "./host-runner.js";
import path from "path";
import { BROWSER_BRIDGE_MISSING_ERROR } from "../utils/register-stella-native-messaging-host.js";
import { registerAppSourceHandlers } from "../ipc/app-source-handlers.js";
import { registerBackendLiveHandlers } from "../ipc/backend-live-handlers.js";
import { registerSelfHostHandlers } from "../ipc/self-host-handlers.js";
import { AppSourceService } from "../services/app-source/app-source-service.js";
import { noteRelaunchWindow, UpdateTransition } from "../services/app-source/update-transition.js";
import { t } from "../services/i18n-service.js";
import { buildAndUploadWebRenderer } from "../services/app-source/web-renderer.js";
import { assertHeadSigned, signHead } from "../launcher-client.js";
import { getMainLogger } from "../observability/main-logger.js";
import { buildBrowserExtensionClientsState, readBrowserExtensionRouting, saveBrowserExtensionRouting, } from "../services/browser-extension-routing-store.js";
import { openDraftPreview } from "../services/app-source/draft-preview.js";
import { isInstalledProduct } from "../app-identity.js";
import { holdForRelaunch, isLauncherPresent, relaunchApp, reportPrepared, } from "../launcher-client.js";
import {
  handleIpc,
} from "../ipc/typed-ipc.js";
const DEFAULT_STELLA_WEB_URL = "https://stella.sh";
const POST_READY_NATIVE_DELAY_MS = 4_000;
const EXTENSION_STATUS_SETTLE_MS = 30_000;
const USER_AWAY_SECONDS = 120;
const readStellaWebBaseUrl = () => {
    const raw = (process.env.STELLA_WEB_URL ??
        process.env.VITE_STELLA_WEB_URL ??
        DEFAULT_STELLA_WEB_URL).trim() || DEFAULT_STELLA_WEB_URL;
    try {
        return new URL(raw).origin;
    }
    catch {
        return DEFAULT_STELLA_WEB_URL;
    }
};
export const registerBootstrapIpcHandlers = (context, resetFlows) => {
    const { config, lifecycle, services, state } = context;
    configureRuntimeAppServices({
        getRunner: lifecycle.getRunner,
        onRunnerChanged: lifecycle.onRunnerChanged,
    });
    if (!state.inAppBrowserService) {
        state.inAppBrowserService = new InAppBrowserService({
            stellaDataDir: state.stellaDataDirPath ?? config.stellaDataDirPath,
            getWindow: () => state.windowManager?.getFullWindow() ?? null,
            ensureBrowserBridgeStarted: () => startStellaBrowserBridge(context),
            openExtensionStore: () => shell.openExternal(STELLA_BROWSER_EXTENSION_STORE_URL),
            getBrowserSetupStatus: () => ({
                bridgeBinaryInstalled: isStellaBrowserBridgeBinaryInstalled(),
                extensionInstalled: isStellaExtensionInstalled(),
            }),
            getBrowserBridgeStatus: () => state.stellaBrowserBridgeService?.getStatus?.(),
            getBrowserBridgeNamespace: () => getBrowserBridgeNamespace(),
            getExtensionStatus: async () => {
                const resource = state.stellaBrowserBridgeService;
                if (!resource?.getExtensionStatus)
                    return false;
                return await resource.getExtensionStatus();
            },
            reconnectExtension: async () => {
                const resource = state.stellaBrowserBridgeService;
                if (!resource) {
                    startStellaBrowserBridge(context);
                    return;
                }
                try {
                    await resource.reconnectExtension();
                }
                catch {
                    await resource.stop();
                    resource.start();
                }
            },
            openPreview: (name, { offscreen }) => openDraftPreview({
                name,
                stellaAppDir: state.stellaAppDir ?? config.stellaAppDir,
                preloadPath: path.join(config.electronDir, "preload.js"),
                offscreen,
            }),
            offscreenMirrorPreloadPath: path.join(config.electronDir, "offscreen-tab-mirror-preload.js"),
            connectionTimeoutMs: 4 * 60 * 1000,
            connectionPollMs: 1000,
            automaticConnectionTimeoutMs: 15 * 1000,
            onStateChanged: (browserState) => {
                for (const window of getAllWindows(context)) {
                    if (!window.isDestroyed()) {
                        window.webContents.send(IPC_BROWSER_VIEW_STATE, browserState);
                    }
                }
            },
        });
    }
    if (!state.inAppBrowserCdpAdapter) {
        state.inAppBrowserCdpAdapter = new InAppBrowserCdpAdapter(state.inAppBrowserService);
    }
    const ensureInAppBrowserAgentRouting = async (capability) => {
        if (!capability) {
            await state.inAppBrowserCdpAdapter.start();
            return;
        }
        const resource = state.stellaBrowserBridgeService;
        if (!resource?.connectAgentCdp) {
            throw new Error("Browser bridge service is not running.");
        }
        const route = await state.inAppBrowserCdpAdapter.createOwnerCapability(capability.sessionId);
        return await resource.connectAgentCdp({
            ownerId: capability.sessionId,
            turnId: capability.turnId,
            ownerLeaseId: capability.ownerLeaseId,
            ownerLeaseIssuedAt: capability.ownerLeaseIssuedAt,
            ...(capability.recover ? { recover: true } : {}),
        }, route.cdpUrl);
    };
    let extensionStatusSettlesAt = 0;
    const ensureInAppBrowserReady = async (capability) => {
        if (!isStellaBrowserBridgeBinaryInstalled()) {
            throw new Error(BROWSER_BRIDGE_MISSING_ERROR);
        }
        startStellaBrowserBridge(context);
        return await ensureInAppBrowserAgentRouting(capability);
    };
    if (!state.inAppBrowserBootstrapServer) {
        state.inAppBrowserBootstrapServer = new InAppBrowserBootstrapServer({
            token: randomUUID(),
            ensureReady: ensureInAppBrowserReady,
            log: (event, fields) => getMainLogger()?.warn(event, fields),
            getExtensionStatus: async () => {
                if (!isStellaBrowserBridgeBinaryInstalled())
                    return false;
                const resource = state.stellaBrowserBridgeService;
                if (!resource || resource.getStatus?.().state !== "connected") {
                    extensionStatusSettlesAt = performance.now() + EXTENSION_STATUS_SETTLE_MS;
                    startStellaBrowserBridge(context);
                    return null;
                }
                const connected = await resource.getExtensionStatus();
                if (!connected && performance.now() < extensionStatusSettlesAt)
                    return null;
                return connected;
            },
        });
        void state.inAppBrowserBootstrapServer.start().catch((error) => {
            console.error("[in-app-browser] Failed to start lazy initialization server:", error);
        });
    }
    state.inAppBrowserHandlersDispose = registerInAppBrowserHandlers({
        service: state.inAppBrowserService,
        ensureAgentRouting: ensureInAppBrowserAgentRouting,
        extensionClients: {
            get: async () => {
                const resource = state.stellaBrowserBridgeService;
                if (resource?.getExtensionClients)
                    return await resource.getExtensionClients();
                return buildBrowserExtensionClientsState(readBrowserExtensionRouting(state.stellaDataDirPath ?? config.stellaDataDirPath), []);
            },
            setRouting: async (routing) => {
                const resource = state.stellaBrowserBridgeService;
                if (resource?.setExtensionRouting)
                    return await resource.setExtensionRouting(routing);
                const dataDir = state.stellaDataDirPath ?? config.stellaDataDirPath;
                saveBrowserExtensionRouting(dataDir, routing);
                return buildBrowserExtensionClientsState(readBrowserExtensionRouting(dataDir), []);
            },
        },
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    let postReadyNativeServicesScheduled = false;
    const schedulePostReadyNativeServices = () => {
        if (postReadyNativeServicesScheduled) {
            return;
        }
        postReadyNativeServicesScheduled = true;
        state.processRuntime.setManagedTimeout(() => {
            postReadyNativeServicesScheduled = false;
            if (!state.appReady || state.isQuitting) {
                return;
            }
            if (isBrowserBridgeEagerStartWorthwhile()) {
                startStellaBrowserBridge(context);
            }
            if (!state.officePreviewBridgeStop) {
                state.officePreviewBridgeStop = startOfficePreviewBridge(context);
            }
        }, POST_READY_NATIVE_DELAY_MS);
    };
    registerUiHandlers({
        uiState: services.uiStateService.state,
        windowManager: state.windowManager,
        updateUiState: (partial) => services.uiStateService.update(partial),
        broadcastUiState: () => services.uiStateService.broadcast(),
        setAppReady: (ready) => {
            state.appReady = ready;
            if (ready) {
                setPreventComputerSleep(loadLocalPreferences(config.stellaDataDirPath).preventComputerSleep);
                scheduleGlobalInputHooksAfterAppReady(context);
                schedulePostReadyNativeServices();
            }
        },
        deactivateVoiceModes: () => services.uiStateService.deactivateVoiceModes(),
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    state.uiStateKvStore = registerUiStateKvHandlers({
        stellaDataDirPath: state.stellaDataDirPath ?? config.stellaDataDirPath,
        getAllWindows: () => getAllWindows(context),
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerCaptureHandlers({
        captureService: services.captureService,
        windowManager: state.windowManager,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerCloudHomeSyncHandlers({
        getStellaDataDir: lifecycle.getStellaDataDir,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    state.processRuntime.registerCleanup("before-quit", "backend-live", registerBackendLiveHandlers({
        getBackendUrl: () => services.authService.getBackendUrl(),
        getToken: (request) => services.authService.getBackendToken(request),
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    }));
    registerMemorySyncHandlers({
        service: services.memorySync,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerMeetingCaptureHandlers({
        getStellaDataDir: lifecycle.getStellaDataDir,
        getController: () => state.meetingCaptureController,
        setController: (controller) => {
            state.meetingCaptureController = controller;
        },
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerExternalOpenerHandlers({
        externalLinkService: services.externalLinkService,
    });
    registerSystemHandlers({
        getDeviceId: () => state.deviceId,
        loadDeviceId: () => loadStellaDeviceId(context),
        authService: services.authService,
        engineAccountAccess: services.engineAccountAccess,
        claudeLocalAccounts: services.claudeLocalAccounts,
        getStellaHostRunner: lifecycle.getRunner,
        onStellaHostRunnerChanged: lifecycle.onRunnerChanged,
        getStellaAppDir: lifecycle.getStellaDataDir,
        getStellaInstallDir: lifecycle.getStellaAppDir,
        externalLinkService: services.externalLinkService,
        ensurePrivilegedActionApproval: (action, message, detail, event) => services.securityPolicyService.ensureApproval(action, message, detail, event),
        hardResetLocalState: resetFlows.hardResetLocalState,
        listUserAsks: () => services.userAskService.listOpenAsks(),
        answerUserAsk: (payload) => services.userAskService.answer(payload),
        cancelUserAsk: (payload) => services.userAskService.cancel(payload),
        getUserAskPolicy: () => services.userAskService.getPolicy(),
        setUserAskPolicy: (payload) => services.userAskService.setPolicy(payload),
        listStoredSecureValues: () => services.userAskService.listStoredSecureValues(),
        deleteStoredSecureValues: (payload) => services.userAskService.deleteStoredSecureValues(payload),
        renameStoredSecureValue: (payload) => services.userAskService.renameStoredSecureValue(payload),
        getSavedValuesSync: () => services.userAskService.getSavedValuesSync(),
        setSavedValuesSync: (payload) => services.userAskService.setSavedValuesSync(payload),
        savedValuesSyncAction: (payload) => services.userAskService.savedValuesSyncAction(payload),
        respondConnectorConnect: (payload) => services.connectorConnectService.respond(payload),
        onPermissionGranted: (kind) => {
            if (kind === "accessibility") {
                scheduleGlobalInputHooksAfterAppReady(context);
            }
        },
        stopGlobalInputHooksForPermissionReset: () => {
            services.globalInputHook.stop();
            state.globalInputHooksStarted = false;
            state.globalInputHooksStartScheduled = false;
        },
        ensureGlobalInputHooksOnMac: () => {
            scheduleGlobalInputHooksAfterAppReady(context);
        },
    });
    registerChatAlertHandlers({
        getStellaDataDir: lifecycle.getStellaDataDir,
        getFullWindow: () => state.windowManager?.getFullWindow() ?? null,
        getUserAskPolicy: () => services.userAskService.getPolicy(),
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerAnonymousCountsHandlers({
        counts: services.anonymousCounts,
        installSource: services.installSource,
        getStellaAppDir: lifecycle.getStellaAppDir,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerScheduleHandlers({
        getStellaHostRunner: lifecycle.getRunner,
        onStellaHostRunnerChanged: lifecycle.onRunnerChanged,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerBrowserHandlers({
        getStellaDataDir: lifecycle.getStellaDataDir,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerRemoteExecutionConsentHandlers({
        getStellaHostRunner: lifecycle.getRunner,
        getPendingRequest: () => pendingRemoteExecutionRequest(context),
        clearPendingRequest: () => clearPendingRemoteExecutionRequest(context),
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    const cloudFileGrants = createCloudConversationFileGrants({
        getBackendUrl: () => services.authService.getBackendUrl(),
        getAuthToken: () => services.authService.getAuthToken(),
    });
    const piLinkedFiles = async (conversationId) => (await lifecycle.getRunner()?.piChat({ op: "files", conversationId }))?.paths ?? [];
    const deviceFileLocator = createDeviceFileLocator({
        getBackendUrl: () => services.authService.getBackendUrl(),
        getAuthToken: () => services.authService.getAuthToken(),
    });
    const deviceFiles = {
        locator: deviceFileLocator,
        getDeviceId: () => state.deviceId,
    };
    const peerDeviceFiles = createPeerDeviceFiles({
        getBackendUrl: () => services.authService.getBackendUrl(),
        getAuthToken: () => services.authService.getAuthToken(),
        getDeviceId: () => state.deviceId,
        sign: async (message) => await (await loadStellaDeviceSigner(context)).sign(message),
    });
    setPeerMediaSource(peerDeviceFiles, () => services.uiStateService.state.conversationId?.trim() || null);
    setDeviceMediaSource(deviceFiles);
    const officePreview = registerOfficePreviewHandlers({
        cloudFileGrants,
        piLinkedFiles,
        deviceFiles,
        peerDeviceFiles,
        getActiveConversationId: () => services.uiStateService.state.conversationId?.trim() || null,
        getAuthToken: () => services.authService.getAuthToken(),
        getStellaAppDir: lifecycle.getStellaAppDir,
        getStellaDataDir: lifecycle.getStellaDataDir,
        localChatHistoryService: services.localChatHistoryService,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerChatEvidenceHandlers({
        getStellaDataDir: lifecycle.getStellaDataDir,
        peerDeviceFiles,
        getActiveConversationId: () => services.uiStateService.state.conversationId?.trim() || null,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    const display = registerDisplayHandlers({
        cloudFileGrants,
        piLinkedFiles,
        deviceFileLocator,
        peerDeviceFiles,
        getActiveConversationId: () => services.uiStateService.state.conversationId?.trim() || null,
        getDeviceId: () => state.deviceId,
        getAuthToken: () => services.authService.getAuthToken(),
        getStellaAppDir: lifecycle.getStellaAppDir,
        getStellaDataDir: lifecycle.getStellaDataDir,
        localChatHistoryService: services.localChatHistoryService,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerAgentHandlers({
        getStellaHostRunner: lifecycle.getRunner,
        onStellaHostRunnerChanged: lifecycle.onRunnerChanged,
        uiState: services.uiStateService.state,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerRuntimeAvailabilityBridge({
        getStellaHostRunner: lifecycle.getRunner,
        onStellaHostRunnerChanged: lifecycle.onRunnerChanged,
    });
    registerLocalChatHandlers({
        localChatHistoryService: services.localChatHistoryService,
        getStellaHostRunner: lifecycle.getRunner,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerThemeHandlers({
        getStellaDataDir: lifecycle.getStellaDataDir,
    });
    registerWebsiteHandlers({
        getWebsiteBaseUrl: readStellaWebBaseUrl,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerNativeIntegrationHandlers({
        requestExternalOAuthApproval: (payload) => services.connectorOAuthService.requestExternalOAuthApproval(payload),
        requestPreregisteredOAuth: (payload) => services.connectorCredentialService.requestPreregisteredOAuth({
            ...payload,
            presentation: "headless",
        }),
        requestDeviceOAuth: (payload) => services.connectorCredentialService.requestDeviceOAuth(payload),
        getAuthToken: () => services.authService.getAuthToken(),
        getBackendUrl: () => services.authService.getBackendUrl(),
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    if (!state.appSourceService) {
        const stellaWindowFocused = () => BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && window.isVisible() && window.isFocused());
        const updateTransition = state.updateTransition ?? new UpdateTransition({
            getWindow: () => state.windowManager?.getFullWindow() ?? null,
            partition: config.sessionPartition,
            holdDir: app.getPath("userData"),
            holdLabel: () => t("desktop.update.holding"),
            onHold: holdForRelaunch,
            log: (event, data) => getMainLogger()?.process(event, data),
        });
        state.updateTransition = updateTransition;
        state.processRuntime.registerCleanup("before-quit", "update-hold", () => updateTransition.finishHold());
        const appSourceService = new AppSourceService({
            stellaAppDir: state.stellaAppDir ?? config.stellaAppDir,
            installed: isInstalledProduct() || process.env.STELLA_APP_SOURCE_INSTALLED === "1",
            broadcast: (next) => {
                if (next.waiting.some((offer) => offer.kind === "draft" && !offer.stale) ||
                    next.remote.status === "ahead" ||
                    next.upstream.status === "ahead") {
                    updateTransition.prewarm();
                }
                for (const window of getAllWindows(context)) {
                    if (!window.isDestroyed()) {
                        window.webContents.send(IPC_APP_SOURCE_STATE, next);
                    }
                }
            },
            isAnyWindowVisible: () => BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && window.isVisible() && !window.isMinimized()),
            requestRuntimeRestart: () => state.stellaHostRunner?.requestRuntimeRestart(),
            applyRendererChanges: (paths, options) => state.rendererSource?.applyChanges(paths, options),
            userQuietFor: async () => {
                if (state.showStella?.isActive()) return 0;
                const window = state.windowManager?.getFullWindow() ?? null;
                if (!window || window.isDestroyed() || !window.isVisible() || !window.isFocused()) return null;
                return (await state.rendererSource?.quietFor()) ?? null;
            },
            recordingOpen: () => Boolean(state.showStella?.isActive()),
            replying: async () => (await state.stellaHostRunner?.replying?.()) === true,
            stellaFocused: () => Boolean(state.showStella?.isActive()) || stellaWindowFocused(),
            isUserAway: () => {
                if (state.showStella?.isActive()) return false;
                const window = state.windowManager?.getFullWindow() ?? null;
                return !window || window.isDestroyed() || !window.isVisible() || window.isMinimized() ||
                    powerMonitor.getSystemIdleTime() >= USER_AWAY_SECONDS;
            },
            coverRenderer: () => updateTransition.cover(),
            beforeRelaunch: () => updateTransition.holdForRelaunch(),
            launcherPreparesOnRelaunch: isLauncherPresent(),
            reportPrepared,
            relaunch: (options) => {
                state.keepRuntimeAcrossRelaunch = options?.keepRuntime === true;
                noteRelaunchWindow(app.getPath("userData"), state.windowManager?.getFullWindow() ?? null, stellaWindowFocused());
                relaunchApp();
            },
            updateScratchDir: path.join(app.getPath("userData"), "update-merge"),
            dispatchAgentBrief: async (brief) => {
                const runner = lifecycle.getRunner();
                const conversationId = services.uiStateService.state.conversationId;
                if (!runner || !conversationId) {
                    throw new Error("Stella isn't ready to install this update yet.");
                }
                const { threadId } = await runner.createBackgroundAgent({
                    conversationId,
                    description: brief.description,
                    prompt: brief.prompt,
                    agentType: "general",
                });
                return { conversationId, threadId };
            },
            tellAgent: async (agentId, messageId, text) => {
                const runner = lifecycle.getRunner();
                if (!runner) return false;
                const outcome = await runner.messageAgent({
                    threadId: agentId,
                    messageId,
                    text: formatAgentMessage({ threadId: "stella", label: "Stella" }, text, { starter: true }),
                });
                return outcome !== "not_found" && outcome !== "refused";
            },
            getDeviceId: () => state.deviceId ?? null,
            modelResolve: async ({ system, user }) => {
                const runner = lifecycle.getRunner();
                if (!runner) {
                    throw new Error("Stella isn't ready to merge this update yet.");
                }
                const { text } = await runner.runOneShotCompletion({
                    agentType: "general",
                    systemPrompt: system,
                    userText: user,
                    maxOutputTokens: 32_000,
                    reasoningEffort: "medium",
                });
                return text;
            },
            agentRunning: async ({ conversationId, threadId }) => {
                const runner = lifecycle.getRunner();
                if (!runner) return null;
                const { agents } = await runner.piChat({ op: "agents", conversationId });
                const agent = agents.find((entry) => entry.threadId === threadId);
                return agent ? agent.status === "running" : null;
            },
            hasConnectedAccount: () => services.authService.getHostHasConnectedAccount(),
            getBackendUrl: () => services.authService.getBackendUrl(),
            getAuthToken: (request) => services.authService.getBackendToken(request),
            onAccountChange: (listener) => services.authService.onAccountChange(listener),
            log: (event, data) => getMainLogger()?.process(event, data),
            beforeAction: assertHeadSigned,
            afterApply: signHead,
            onForkCurrent: (cwd) => buildAndUploadWebRenderer(cwd, {
                getBackendUrl: () => services.authService.getBackendUrl(),
                getAuthToken: () => services.authService.getAuthToken(),
                log: (event, data) => getMainLogger()?.process(event, data),
            }),
        });
        state.appSourceService = appSourceService;
        state.processRuntime.registerCleanup("will-quit", "app-source", () => {
            appSourceService.dispose();
        });
    }
    registerSelfHostHandlers({
        service: services.selfHostService,
        appPartition: config.sessionPartition,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    registerAppSourceHandlers({
        getService: () => state.appSourceService ?? null,
        appPartition: config.sessionPartition,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    const toggleRealtimeVoiceImpl = () => toggleRealtimeVoice({
        uiStateService: services.uiStateService,
    });
    let wakeword = null;
    let wakewordPausedForVoice = services.uiStateService.state.isVoiceRtcActive;
    let wakewordPausedForDictation = false;
    const syncWakewordPause = () => {
        wakeword?.setPaused(wakewordPausedForVoice || wakewordPausedForDictation);
    };
    const voice = registerVoiceHandlers({
        uiState: services.uiStateService.state,
        getAppReady: () => state.appReady,
        windowManager: state.windowManager,
        broadcastUiState: () => services.uiStateService.broadcast(),
        toggleRealtimeVoice: toggleRealtimeVoiceImpl,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
        getStellaHostRunner: lifecycle.getRunner,
        onStellaHostRunnerChanged: lifecycle.onRunnerChanged,
        getOverlayController: () => state.overlayController ?? null,
        getActiveCloudConversationCacheAuthority: () => services.localChatHistoryService.getActiveCloudConversationCacheAuthority(),
        stellaAppDir: state.stellaAppDir,
        stellaDataDirPath: state.stellaDataDirPath,
    });
    const dictationTap = registerDictationHandlers({
        windowManager: state.windowManager,
        stellaAppDir: config.stellaAppDir,
        getCompanionController: () => state.companionController ?? null,
        getStellaDataDir: lifecycle.getStellaDataDir,
        getUiState: (key) => state.uiStateKvStore?.get(key) ?? null,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
        onDictationActiveChanged: (active) => {
            wakewordPausedForDictation = active;
            syncWakewordPause();
        },
    });
    services.globalInputHook.setDictationTapHandlers(dictationTap);
    const showStella = registerShowStellaHandlers({
        getStellaDataDir: lifecycle.getStellaDataDir,
        getOverlay: () => state.overlayController ?? null,
        getFullWindow: () => state.windowManager?.getFullWindow() ?? null,
        ensureFullWindow: () => state.windowManager?.ensureFullWindow({ hidden: true }) ?? null,
        showFullWindow: () => state.windowManager?.showWindow(),
        input: services.globalInputHook,
        captureService: services.captureService,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
        isOverlaySender: (event) => {
            const overlay = state.overlayController?.getWebContents();
            return Boolean(overlay && event.sender === overlay);
        },
    });
    state.showStella = showStella;
    app.on("will-quit", () => showStella.dispose());
    registerCompanionHandlers({
        getCompanionController: () => state.companionController ?? null,
        windowManager: state.windowManager,
        assertPrivilegedSender: (event, channel) => services.externalLinkService.assertPrivilegedSender(event, channel),
    });
    services.uiStateService.onVoiceActiveChanged((active) => {
        wakewordPausedForVoice = active;
        syncWakewordPause();
    });
    syncWakewordPause();
    state.processRuntime.setManagedTimeout(() => {
        const stellaDataDir = lifecycle.getStellaDataDir();
        const wakePrefs = stellaDataDir
            ? loadLocalPreferences(stellaDataDir)
            : { wakeWordEnabled: false, wakeWordThreshold: 0.6 };
        wakeword = new WakewordService({
            threshold: wakePrefs.wakeWordThreshold,
            onWake: (event) => {
                if (services.uiStateService.state.isVoiceRtcActive)
                    return;
                console.log(`[wakeword] detected "${event.model}" (score=${event.score.toFixed(3)})`);
                toggleRealtimeVoiceImpl();
            },
        });
        syncWakewordPause();
        wakeword.setEnabled(wakePrefs.wakeWordEnabled);
    }, 0);
    const restartWakewordAfterResume = () => wakeword?.restart();
    powerMonitor.on("resume", restartWakewordAfterResume);
    state.processRuntime.registerCleanup("will-quit", "wakeword-service", () => {
        powerMonitor.removeListener("resume", restartWakewordAfterResume);
        wakeword?.dispose();
    });
    handleIpc(IPC_PREFERENCES_GET_WAKE_WORD, (event) => {
        if (!services.externalLinkService.assertPrivilegedSender(event, IPC_PREFERENCES_GET_WAKE_WORD)) {
            throw new Error("Blocked untrusted preferences:getWakeWord request.");
        }
        const root = lifecycle.getStellaDataDir();
        if (!root)
            return false;
        return loadLocalPreferences(root).wakeWordEnabled;
    });
    handleIpc(IPC_PREFERENCES_SET_WAKE_WORD, (event, enabled) => {
        if (!services.externalLinkService.assertPrivilegedSender(event, IPC_PREFERENCES_SET_WAKE_WORD)) {
            throw new Error("Blocked untrusted preferences:setWakeWord request.");
        }
        const next = enabled === true;
        const root = lifecycle.getStellaDataDir();
        if (root) {
            updateLocalPreferences(root, { wakeWordEnabled: next });
        }
        wakeword?.setEnabled(next);
        for (const window of BrowserWindow.getAllWindows()) {
            if (!window.isDestroyed()) {
                window.webContents.send(IPC_PREFERENCES_WAKE_WORD_CHANGED, next);
            }
        }
        return { enabled: next };
    });
    state.deviceRequestHandlers = {
        readFile: display.readFileForRequest,
        readThumbnail: display.readThumbnailForRequest,
        statPath: display.statForRequest,
        listFolder: display.listForRequest,
        renderOfficePreview: officePreview.renderForRequest,
        voiceConfig: voice.configForRequest,
        voiceExecuteTool: voice.executeToolForRequest,
        releaseSavedValue: (params) => services.userAskService.releaseSaved(params),
        claudeLogin: services.claudeLocalAccounts
            ? {
                start: (params) => services.claudeLocalAccounts.startRemoteLogin(params),
                finish: (params) => services.claudeLocalAccounts.finishRemoteLogin(params),
                cancel: (params) => services.claudeLocalAccounts.cancelRemoteLogin(params),
            }
            : undefined,
    };
};
