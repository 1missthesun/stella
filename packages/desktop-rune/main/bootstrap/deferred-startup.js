import path from "node:path";
import { getMainLogger } from "../observability/main-logger.js";
import { startupAppPainted } from "../observability/app-paint.js";
import { sweepOrphanedHelpers } from "../services/orphaned-helpers.js";
import { resolveStellaBrowserBinaryPath } from "../utils/stella-browser-paths.js";
import { getTotalSystemMemoryMb, isLowMemoryWindowsDevice, } from "@stella/node-shared/shared/resource-profile.js";
import { getCompanionEnabled } from "@stella/node-shared/preferences/local-preferences";
import { noticeLinuxRealtimeLimitOnce } from "../linux-realtime-limit.js";
import { removeEngineTimingLinesOnce } from "../observability/launcher-log-cleanup.js";
const OVERLAY_STARTUP_WARM_DELAY_MS = 5_000;
const LAUNCHER_LOG_CLEANUP_DELAY_MS = 15_000;
const runDeferredStartupTask = async (context, task) => {
    if (task.delayMs) {
        const completed = await context.state.processRuntime.wait(task.delayMs);
        if (!completed) {
            return false;
        }
    }
    if (context.state.isQuitting ||
        context.state.processRuntime.isShuttingDown()) {
        return false;
    }
    await task.run();
    return true;
};
const scheduleOverlayWarmup = (context) => {
    const { state } = context;
    if (isLowMemoryWindowsDevice()) {
        getMainLogger()?.process("startup.overlay-warmup.skipped-low-memory-windows", {
            totalMemoryMb: getTotalSystemMemoryMb(),
        });
        return;
    }
    state.processRuntime.setManagedTimeout(() => {
        void (async () => {
            if (state.isQuitting || state.processRuntime.isShuttingDown()) {
                return;
            }
            const warmed = await state.overlayController?.warmForStartup();
            getMainLogger()?.process("startup.overlay-warmup", {
                warmed: warmed === true,
                elapsedMs: Math.round(process.uptime() * 1000),
            });
        })().catch((error) => {
            console.debug("[startup] Overlay warmup failed:", error instanceof Error ? error.message : String(error));
        });
    }, OVERLAY_STARTUP_WARM_DELAY_MS);
};
const createDeferredStartupTasks = (context) => {
    const { config, state } = context;
    const isHandover = Boolean(state.handover);
    if (isHandover) {
        // During a zero-restart host+main handover, only re-attach the detached host runner here.
        // Cold-launch tasks (including `appSourceService.start()` / launch journal reconciliation)
        // are coordinated explicitly by the Kernel swapper ONLY after both host health and UI accept.
        return [
            {
                label: "host-runner",
                run: () => {
                    getMainLogger()?.process("startup.host-runner.kickoff", {
                        elapsedMs: Math.round(process.uptime() * 1000),
                        handover: true,
                    });
                    context.services.localChatHistoryService.warmCloudConversationCache();
                    state.startHostRunner?.();
                },
            },
        ];
    }
    return [
        {
            label: "host-runner",
            run: () => {
                getMainLogger()?.process("startup.host-runner.kickoff", {
                    elapsedMs: Math.round(process.uptime() * 1000),
                });
                context.services.localChatHistoryService.warmCloudConversationCache();
                state.startHostRunner?.();
            },
        },
        {
            // Once per install, off the startup path: the per-keystroke timing lines older
            // engines wrote to the launcher's electron.log.
            label: "launcher-log-cleanup-schedule",
            run: () => {
                state.processRuntime.setManagedTimeout(() => {
                    if (state.isQuitting || state.processRuntime.isShuttingDown()) {
                        return;
                    }
                    void removeEngineTimingLinesOnce().catch((error) => {
                        console.debug("[startup] Launcher log cleanup failed:", error instanceof Error ? error.message : String(error));
                    });
                }, LAUNCHER_LOG_CLEANUP_DELAY_MS);
            },
        },
        {
            label: "orphaned-helpers",
            afterAppPaint: true,
            run: () => {
                const browserBinaryDirectories = [resolveStellaBrowserBinaryPath()]
                    .filter((binaryPath) => Boolean(binaryPath))
                    .map((binaryPath) => path.dirname(binaryPath));
                void sweepOrphanedHelpers({ browserBinaryDirectories }).catch((error) => {
                    console.debug("[startup] Orphaned helper sweep failed:", error instanceof Error ? error.message : String(error));
                });
            },
        },
        {
            label: "app-source",
            afterAppPaint: true,
            run: () => {
                state.appSourceService?.start();
            },
        },
        {
            label: "overlay-warmup-schedule",
            afterAppPaint: true,
            run: () => {
                scheduleOverlayWarmup(context);
            },
        },
        {
            label: "linux-realtime-limit-notice",
            afterAppPaint: true,
            run: () => {
                void noticeLinuxRealtimeLimitOnce({
                    showDialog: config.install !== "harness",
                    window: state.windowManager?.getFullWindow() ?? null,
                }).catch((error) => {
                    console.debug("[startup] Real-time limit notice failed:", error instanceof Error ? error.message : String(error));
                });
            },
        },
        {
            label: "companion-restore",
            afterAppPaint: true,
            run: () => {
                const stellaDataDir = state.stellaDataDirPath ?? config.stellaDataDirPath;
                if (!stellaDataDir || !getCompanionEnabled(stellaDataDir)) {
                    return;
                }
                void state.companionController
                    ?.show({ focus: false, persist: false })
                    .catch((error) => {
                    console.debug("[startup] Companion restore failed:", error instanceof Error ? error.message : String(error));
                });
            },
        },
    ];
};
export const startDeferredStartup = (context) => {
    const { state } = context;
    if (state.deferredStartupSequence) {
        return state.deferredStartupSequence;
    }
    state.deferredStartupSequence = (async () => {
        for (const task of createDeferredStartupTasks(context)) {
            if (task.afterAppPaint) {
                await startupAppPainted;
            }
            const completed = await runDeferredStartupTask(context, task);
            if (!completed) {
                return;
            }
        }
    })().catch((error) => {
        console.error("[startup] Deferred startup failed:", error.message);
    });
    return state.deferredStartupSequence;
};
