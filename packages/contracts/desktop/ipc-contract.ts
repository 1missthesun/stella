import type {
  BackendLiveEvent,
  BackendLiveUnwatchRequest,
  BackendLiveWatchRequest,
} from "./backend-live.js";
import type {
  ChatContext,
  ChatContextUpdate,
  LocalCronJobRecord,
  LocalCronJobUpdatePatch,
  LocalHeartbeatConfigRecord,
  LocalHeartbeatUpsertInput,
  LocalLlmCredentialSummary,
  ScheduledConversationEvent,
  VoiceRuntimeSnapshot,
} from "../index.js";
import type { ReasoningEffortLevel } from "../reasoning-effort.js";
import type { AnonymousCountRequest } from "../telemetry/anonymous-counts.js";
import type { InstallGuide } from "../install-source.js";
import type {
  ShowStellaBuildResult,
  ShowStellaInk,
  ShowStellaOverlayState,
  ShowStellaOverlayInfo,
  ShowStellaRecorded,
  ShowStellaRecorderResult,
  ShowStellaReviewAction,
  ShowStellaSendRequest,
  ShowStellaStatus,
  ShowStellaTranscript,
} from "./show-stella.js";
import type {
  AccountHint,
  AccountSessionSummary,
  SignOutOptions,
  AuthSessionSnapshot,
} from "../auth-session.js";
import type { StellaBrowserBridgeStatus } from "../browser-bridge-status.js";
import type {
  DesktopServerState,
  SelfHostConnectResult,
  SelfHostSwitchResult,
  DesktopServerEntry,
  SelfHostInspectResult,
  SelfHostPairingStartResult,
  SelfHostPairingStatusResult,
} from "./self-host.js";
import type {
  DriveEvidenceSource,
  EvidenceCard,
  EvidenceCardSet,
} from "../chat-evidence.js";
import type {
  ChatGptProfileSummary,
  ChatGptProfilesState,
} from "../chatgpt-siwc-types.js";
import type { AntigravitySignInProgress, AntigravityStatus } from "../antigravity.js";
import type {
  ClaudeCliInstallProgress,
  ClaudeCliInstallResult,
  ClaudeLocalAccountsState,
  ClaudeLocalConfig,
  ClaudeLocalLoginStart,
} from "../claude-local-accounts.js";
import type {
  CloudConversationCacheAuthority,
  CloudConversationCacheLifecycleAuthority,
  CloudConversationCachePurgeResult,
  CloudConversationCacheReplaceInput,
  CloudConversationCacheReplaceResult,
  CloudConversationCacheSnapshot,
} from "../cloud-conversation-cache.js";
import type {
  CloudHomeImportOwnership,
  LocalCloudHomeScan,
} from "../cloud-home-sync.js";
import type {
  DeviceFileMissingReason,
  DeviceFileSource,
} from "../device-files.js";
import type { ExecutionTarget } from "../execution-placement.js";
import type {
  EventRecord,
  LocalChatLineageWindow,
  LocalChatMessageWindow,
  LocalChatUpdatedPayload,
  LocalModelUsagePage,
} from "../local-chat.js";
import type { RealtimeVoicePreferences } from "../local-preferences.js";
import type { MessageSoundPreferences, UnreadBadge } from "../message-sound.js";
import type { RuntimeModelCatalogSnapshot } from "../model-catalog.js";
import type { PiChatEventsPayload, PiChatRequest } from "../pi-chat.js";
import type {
  OfficePreviewRef,
  OfficePreviewSnapshot,
} from "../office-preview.js";
import type { RuntimeVoiceOrchestratorConfig } from "../protocol/index.js";
import type { ConversationFocusRoot } from "../reply-refs.js";
import type { UiStateSnapshot } from "../ui-state.js";
import type {
  VoiceProviderSessionRefusal,
  VoiceSessionFailure,
} from "../voice-failure.js";
import type {
  UserAsk,
  UserAskAnswer,
  UserAskEscalationPolicy,
  UserAskState,
  UserAskStoredSecureValue,
} from "../user-ask.js";
import type { SavedValuesSyncAction, SavedValuesSyncStatus } from "../saved-values.js";
import type { AppSourceActionResult, AppSourceState } from "./app-source.js";
import type {
  BrowserExtensionClientsState,
  BrowserExtensionRouting,
  BrowserViewLayout,
  BrowserViewState,
} from "./browser-view.js";
import type {
  CompanionActivity,
  CompanionDragMove,
  CompanionLayout,
  CompanionPanelStatus,
  CompanionSendRequest,
  CompanionState,
  CompanionVisibility,
} from "./companion.js";
import type {
  ViewerWindowAct,
  ViewerWindowClosed,
  ViewerWindowMove,
  ViewerWindowTicket,
} from "./viewer-window.js";
import type { ExternalOpener } from "./external-openers.js";
import type { MemorySyncEraseResult, MemorySyncStatus } from "./memory-sync.js";
import type { UiState } from "./ui.js";
import type {
  ContextMenuCollectReply,
  ContextMenuCollectRequest,
  ContextMenuSelection,
} from "./context-menu.js";
import {
  IPC_PI_CHAT_EVENTS,
  IPC_PI_CHAT_REQUEST,
  IPC_AGENT_SEND_INPUT,
  IPC_APP_HARD_RESET,
  IPC_APP_QUIT_FOR_RESTART,
  IPC_APP_RELAUNCH,
  IPC_APP_RELOAD,
  IPC_APP_SET_READY,
  IPC_APP_SOURCE_APPLY,
  IPC_APP_SOURCE_APPLY_UPSTREAM,
  IPC_APP_SOURCE_GET_STATE,
  IPC_APP_SOURCE_SKIP,
  IPC_APP_SOURCE_SET_AUTO_UPDATE,
  IPC_APP_SOURCE_STATE,
  IPC_APP_SOURCE_UNDO,
  IPC_AUTH_APPLY_SESSION_TOKEN,
  IPC_AUTH_DELETE_USER,
  IPC_AUTH_FORGET_ACCOUNT_HINT,
  IPC_AUTH_GET_ACCOUNT_HINT,
  IPC_AUTH_GET_CHALLENGE_TOKEN,
  IPC_AUTH_GET_SESSION,
  IPC_AUTH_GET_TOKEN,
  IPC_AUTH_LIST_SESSIONS,
  IPC_AUTH_REVOKE_SESSION,
  IPC_AUTH_REVOKE_SESSIONS,
  IPC_AUTH_SESSION_INVALIDATED,
  IPC_AUTH_SIGN_OUT,
  IPC_BROWSER_BRIDGE_STATUS,
  IPC_BROWSER_VIEW_CLOSE_TAB,
  IPC_BROWSER_VIEW_CONNECT,
  IPC_BROWSER_VIEW_CREATE_TAB,
  IPC_BROWSER_VIEW_GET_STATE,
  IPC_BROWSER_VIEW_GO_BACK,
  IPC_BROWSER_VIEW_GO_FORWARD,
  IPC_BROWSER_VIEW_HIDE,
  IPC_BROWSER_VIEW_NAVIGATE,
  IPC_BROWSER_VIEW_RELOAD,
  IPC_BROWSER_EXTENSION_CLIENTS_CHANGED,
  IPC_BROWSER_EXTENSION_GET_CLIENTS,
  IPC_BROWSER_EXTENSION_SET_ROUTING,
  IPC_BROWSER_VIEW_REQUEST_EXTENSION_CONNECT,
  IPC_BROWSER_VIEW_SELECT_TAB,
  IPC_BROWSER_VIEW_SET_LAYOUT,
  IPC_BROWSER_VIEW_SET_OWNER_SCOPE,
  IPC_BROWSER_VIEW_SHOW,
  IPC_BROWSER_VIEW_STATE,
  IPC_CAPTURE_BEGIN_REGION_CAPTURE,
  IPC_CAPTURE_REGION_FAILED,
  IPC_CHAT_CONTEXT_GET,
  IPC_CHAT_CONTEXT_REMOVE_SCREENSHOT,
  IPC_CHAT_CONTEXT_SET,
  IPC_CHAT_CONTEXT_UPDATED,
  IPC_CHAT_EVIDENCE_CARDS,
  IPC_CHAT_EVIDENCE_DRIVE_CARDS,
  IPC_CHATGPT_CANCEL_SIGN_IN,
  IPC_CHATGPT_LIST_MODELS,
  IPC_CHATGPT_LIST_PROFILES,
  IPC_CHATGPT_PROFILES_CHANGED,
  IPC_CHATGPT_REMOVE,
  IPC_CHATGPT_SET_ACTIVE,
  IPC_CHATGPT_SIGN_IN,
  IPC_CHATGPT_SIGN_OUT,
  IPC_CLAUDE_ACCOUNTS_CANCEL_LOGIN,
  IPC_CLAUDE_ACCOUNTS_CHANGED,
  IPC_ANTIGRAVITY_ANSWER,
  IPC_ANTIGRAVITY_CANCEL,
  IPC_ANTIGRAVITY_SIGN_IN,
  IPC_ANTIGRAVITY_SIGN_IN_PROGRESS,
  IPC_ANTIGRAVITY_SIGN_OUT,
  IPC_ANTIGRAVITY_STATUS,
  IPC_CLAUDE_ACCOUNTS_INSTALL_CLI,
  IPC_CLAUDE_ACCOUNTS_INSTALL_PROGRESS,
  IPC_CLAUDE_ACCOUNTS_FINISH_LOGIN,
  IPC_CLAUDE_ACCOUNTS_LIST,
  IPC_CLAUDE_ACCOUNTS_SIGN_OUT,
  IPC_CLAUDE_ACCOUNTS_START_LOGIN,
  IPC_CLAUDE_ACCOUNTS_WAIT_LOGIN,
  IPC_CLOUD_CONVERSATION_CACHE_ACTIVATE_AUTHORITY,
  IPC_CLOUD_CONVERSATION_CACHE_PURGE_CONVERSATION,
  IPC_CLOUD_CONVERSATION_CACHE_READ,
  IPC_CLOUD_CONVERSATION_CACHE_REPLACE,
  IPC_CLOUD_CONVERSATION_CACHE_RETAIN_ACCOUNT,
  IPC_CLOUD_HOME_CONFIRM_IMPORT_OWNERSHIP,
  IPC_CLOUD_HOME_GET_IMPORT_OWNERSHIP,
  IPC_CLOUD_HOME_SCAN_LOCAL,
  IPC_COMPANION_ACTIVITY,
  IPC_COMPANION_DRAG_END,
  IPC_COMPANION_DRAG_MOVE,
  IPC_COMPANION_DRAG_START,
  IPC_COMPANION_FOCUS,
  IPC_COMPANION_GET_STATE,
  IPC_COMPANION_GET_VISIBLE,
  IPC_COMPANION_HELLO,
  IPC_COMPANION_HOVER,
  IPC_COMPANION_LAYOUT,
  IPC_COMPANION_OPEN_MAIN,
  IPC_COMPANION_PANEL_STATUS,
  IPC_COMPANION_PUBLISH_STATE,
  IPC_COMPANION_SEND,
  IPC_COMPANION_SEND_REQUESTED,
  IPC_COMPANION_SET_EXPANDED,
  IPC_COMPANION_SET_VISIBLE,
  IPC_COMPANION_SHOW_CONTEXT_MENU,
  IPC_CONTEXT_MENU_COLLECT,
  IPC_CONTEXT_MENU_ITEMS,
  IPC_CONTEXT_MENU_SELECT,
  IPC_COMPANION_STATE,
  IPC_COMPANION_TOGGLE_EXPANDED,
  IPC_COMPANION_VISIBLE_CHANGED,
  IPC_BACKEND_LIVE_ACCOUNT,
  IPC_BACKEND_LIVE_EVENT,
  IPC_BACKEND_LIVE_NUDGE,
  IPC_BACKEND_LIVE_UNWATCH,
  IPC_BACKEND_LIVE_WATCH,
  IPC_CONNECTOR_CONNECT_REQUEST,
  IPC_CONNECTOR_CONNECT_RESPOND,
  IPC_CONNECTOR_CONNECT_UPDATE,
  IPC_CUSTOMIZATIONS_RESET,
  IPC_DEVICE_GET_ID,
  IPC_DIAGNOSTICS_EXPORT_LOGS,
  IPC_DIAGNOSTICS_OPEN_LOGS,
  IPC_DIAGNOSTICS_RECORD_HEAP_TRACE,
  IPC_DIAGNOSTICS_REPORT_ERROR,
  IPC_DIAGNOSTICS_REPORT_TIMING,
  IPC_DICTATION_ACTIVE_CHANGED,
  IPC_DICTATION_CANCEL_OPENROUTER,
  IPC_DICTATION_CAPTURE_ARM,
  IPC_DICTATION_CAPTURE_AUDIO,
  IPC_DICTATION_CAPTURE_CLOSE,
  IPC_DICTATION_CAPTURE_EVENT,
  IPC_DICTATION_CAPTURE_OPEN,
  IPC_DICTATION_CAPTURE_READY,
  IPC_DICTATION_GET_SHORTCUT,
  IPC_DICTATION_GET_SOUND_EFFECTS_ENABLED,
  IPC_DICTATION_HAS_OPENROUTER_KEY,
  IPC_DICTATION_PLAY_SOUND,
  IPC_DICTATION_SET_SHORTCUT,
  IPC_DICTATION_SET_SOUND_EFFECTS_ENABLED,
  IPC_DICTATION_TOGGLE,
  IPC_DICTATION_TRANSCRIBE_WITH_OPENROUTER,
  IPC_DICTATION_ON_DEVICE_STATUS,
  IPC_DICTATION_ON_DEVICE_START,
  IPC_DICTATION_ON_DEVICE_AUDIO,
  IPC_DICTATION_ON_DEVICE_FINISH,
  IPC_DICTATION_ON_DEVICE_CANCEL,
  IPC_DICTATION_ON_DEVICE_TRANSCRIBE_FILE,
  IPC_DICTATION_OPEN_SYSTEM_DICTATION_SETTINGS,
  IPC_SHOW_STELLA_STATUS,
  IPC_SHOW_STELLA_TOGGLE,
  IPC_SHOW_STELLA_READ_AUDIO,
  IPC_SHOW_STELLA_BUILD,
  IPC_SHOW_STELLA_RECORDED,
  IPC_SHOW_STELLA_OVERLAY_STATE,
  IPC_SHOW_STELLA_INK,
  IPC_SHOW_STELLA_STOP_RECORDER,
  IPC_SHOW_STELLA_FRAME,
  IPC_SHOW_STELLA_VIDEO_CHUNK,
  IPC_SHOW_STELLA_RECORDER_STARTED,
  IPC_SHOW_STELLA_RECORDER_STOPPED,
  IPC_SHOW_STELLA_RECORDER_FAILED,
  IPC_SHOW_STELLA_DONE,
  IPC_SHOW_STELLA_REVIEW,
  IPC_SHOW_STELLA_REVIEW_FOCUSABLE,
  IPC_SHOW_STELLA_PENDING,
  IPC_SHOW_STELLA_SEND,
  IPC_SHOW_STELLA_SENT,
  IPC_SHOW_STELLA_OVERLAY_INFO,
  IPC_DISPLAY_CANVAS_DRIVE_URL,
  IPC_DISPLAY_CANVAS_FILE_URL,
  IPC_DISPLAY_CANVAS_HTML_CHANGED,
  IPC_DISPLAY_CANVAS_HTML_URL,
  IPC_DISPLAY_LIST_CANVAS_HTML,
  IPC_DISPLAY_LIST_FOLDER,
  IPC_DISPLAY_MEDIA_SOURCE,
  IPC_DISPLAY_OPEN_SHARED_CANVAS,
  IPC_DISPLAY_OPEN_SHARE_LINK,
  IPC_DISPLAY_READ_FILE,
  IPC_DISPLAY_SET_SELECTED_DEVICE,
  IPC_DISPLAY_STAT_PATH,
  IPC_DISPLAY_TRASH_FORCE_DELETE,
  IPC_DISPLAY_TRASH_LIST,
  IPC_DISPLAY_UPDATE,
  IPC_ENGINE_ACCOUNTS_CANCEL_CONNECT_CHATGPT_CLOUD,
  IPC_ENGINE_ACCOUNTS_CONNECT_CHATGPT_CLOUD,
  IPC_EXECUTION_ANSWER_REMOTE_REQUEST,
  IPC_EXECUTION_PENDING_REMOTE_REQUEST,
  IPC_EXECUTION_REMOTE_REQUEST,
  IPC_EXECUTION_TARGET_SET,
  IPC_GLOBAL_SHORTCUTS_SET_SUSPENDED,
  IPC_HOST_CONFIGURE_RUNTIME,
  IPC_HOST_SET_CLOUD_SYNC,
  IPC_LLM_CREDENTIALS_CANCEL_OAUTH,
  IPC_LLM_CREDENTIALS_DELETE,
  IPC_LLM_CREDENTIALS_DELETE_OAUTH,
  IPC_LLM_CREDENTIALS_LIST,
  IPC_LLM_CREDENTIALS_LIST_OAUTH,
  IPC_LLM_CREDENTIALS_LIST_OAUTH_PROVIDERS,
  IPC_LLM_CREDENTIALS_LOGIN_OAUTH,
  IPC_LLM_CREDENTIALS_SAVE,
  IPC_LLM_CREDENTIALS_VALIDATE_OAUTH,
  IPC_LOCAL_CHAT_GET_OR_CREATE_ID,
  IPC_LOCAL_CHAT_LIST_ACTIVITY,
  IPC_LOCAL_CHAT_LIST_FILES,
  IPC_LOCAL_CHAT_LIST_LINEAGE_MESSAGES,
  IPC_LOCAL_CHAT_LIST_MESSAGES,
  IPC_LOCAL_CHAT_LIST_MESSAGES_AFTER,
  IPC_LOCAL_CHAT_LIST_MESSAGES_BEFORE,
  IPC_LOCAL_CHAT_LIST_MODEL_USAGE,
  IPC_LOCAL_CHAT_SET_ACTIVE_ID,
  IPC_LOCAL_CHAT_UPDATED,
  IPC_MEDIA_COPY_ATTACHMENT,
  IPC_CLIPBOARD_WRITE_TEXT,
  IPC_MEDIA_COPY_IMAGE,
  IPC_MEDIA_SAVE_OUTPUT,
  IPC_MEETINGS_OPEN_FOLDER,
  IPC_MEETINGS_PAUSE,
  IPC_MEETINGS_RESUME,
  IPC_MEETINGS_START,
  IPC_MEETINGS_STATUS,
  IPC_MEETINGS_STOP,
  IPC_MEMORY_SYNC_ERASE_LOCAL,
  IPC_MEMORY_SYNC_GET_STATUS,
  IPC_MEMORY_SYNC_NOW,
  IPC_MEMORY_SYNC_SET_HELD,
  IPC_MEMORY_SYNC_STATUS,
  IPC_NATIVE_INTEGRATIONS_ADD_ACCOUNT,
  IPC_NATIVE_INTEGRATIONS_DISABLE,
  IPC_NATIVE_INTEGRATIONS_ENABLE,
  IPC_NATIVE_INTEGRATIONS_LIST,
  IPC_NATIVE_INTEGRATIONS_REMOVE_ACCOUNT,
  IPC_NATIVE_INTEGRATIONS_SET_PRIMARY_ACCOUNT,
  IPC_OFFICE_PREVIEW_LIST,
  IPC_OFFICE_PREVIEW_START,
  IPC_OFFICE_PREVIEW_UPDATE,
  IPC_OVERLAY_END_REGION_CAPTURE,
  IPC_OVERLAY_HIDE_WINDOW_HIGHLIGHT,
  IPC_OVERLAY_PREVIEW_WINDOW_HIGHLIGHT_AT_POINT,
  IPC_OVERLAY_SET_INTERACTIVE,
  IPC_OVERLAY_START_REGION_CAPTURE,
  IPC_OVERLAY_WINDOW_HIGHLIGHT,
  IPC_PERMISSIONS_GET_STATUS,
  IPC_PERMISSIONS_OPEN_SETTINGS,
  IPC_PERMISSIONS_REQUEST,
  IPC_PERMISSIONS_RESET,
  IPC_PERMISSIONS_RESET_MICROPHONE,
  IPC_PREFERENCES_GET_LOCKED_COMPUTER_USE,
  IPC_PREFERENCES_GET_MODELS,
  IPC_PREFERENCES_GET_ONBOARDING_COMPLETED,
  IPC_PREFERENCES_GET_PREVENT_SLEEP,
  IPC_PREFERENCES_GET_READ_ALOUD,
  IPC_PREFERENCES_GET_MESSAGE_SOUND,
  IPC_PREFERENCES_GET_TELEMETRY,
  IPC_PREFERENCES_GET_WAKE_WORD,
  IPC_PREFERENCES_LIST_CLAUDE_CODE_MODELS,
  IPC_PREFERENCES_LIST_MODELS,
  IPC_PREFERENCES_MODELS_UPDATED,
  IPC_PREFERENCES_LOCAL_MODELS_CHANGED,
  IPC_PREFERENCES_READ_ALOUD_CHANGED,
  IPC_PREFERENCES_SET_LOCKED_COMPUTER_USE,
  IPC_PREFERENCES_SET_MODELS,
  IPC_PREFERENCES_SET_MODELS_AT,
  IPC_PREFERENCES_SET_ONBOARDING_COMPLETED,
  IPC_PREFERENCES_SET_PREVENT_SLEEP,
  IPC_PREFERENCES_SET_READ_ALOUD,
  IPC_PREFERENCES_SET_MESSAGE_SOUND,
  IPC_SYSTEM_IS_QUIET,
  IPC_APP_SET_UNREAD_BADGE,
  IPC_PREFERENCES_SET_TELEMETRY,
  IPC_ANONYMOUS_COUNTS_GET,
  IPC_ANONYMOUS_COUNTS_SET,
  IPC_ANONYMOUS_COUNTS_RECORD,
  IPC_APP_RELEASE_INFO,
  IPC_INSTALL_SOURCE_GUIDE,
  IPC_PREFERENCES_SET_WAKE_WORD,
  IPC_PREFERENCES_WAKE_WORD_CHANGED,
  IPC_PROMPT_PRESETS_DELETE,
  IPC_PROMPT_PRESETS_LIST,
  IPC_PROMPT_PRESETS_READ,
  IPC_PROMPT_PRESETS_SAVE,
  IPC_PROMPT_PRESETS_SELECT,
  IPC_REGION_CANCEL,
  IPC_REGION_CLICK,
  IPC_REGION_COMMIT_PREPARED,
  IPC_REGION_GET_WINDOW_CAPTURE,
  IPC_REGION_PREPARE_SELECTION,
  IPC_REGION_SELECT,
  IPC_RUNTIME_AVAILABILITY,
  IPC_SCHEDULE_LIST_CONVERSATION_EVENTS,
  IPC_SCHEDULE_LIST_CRON_JOBS,
  IPC_SCHEDULE_LIST_HEARTBEATS,
  IPC_SCHEDULE_REMOVE_CRON_JOB,
  IPC_SCHEDULE_RUN_CRON_JOB,
  IPC_SCHEDULE_RUN_HEARTBEAT,
  IPC_SCHEDULE_UPDATE_CRON_JOB,
  IPC_SCHEDULE_UPDATED,
  IPC_SCHEDULE_UPSERT_HEARTBEAT,
  IPC_SCREENSHOT_CAPTURE,
  IPC_SHELL_LIST_OPENERS,
  IPC_SHELL_OPEN_EXTERNAL,
  IPC_SHELL_OPEN_PATH,
  IPC_SHELL_OPEN_WITH,
  IPC_SHELL_SAVE_FILE_AS,
  IPC_SHELL_SHOW_IN_FOLDER,
  IPC_THEME_LIST_INSTALLED,
  IPC_UI_GET_STATE,
  IPC_UI_SET_STATE,
  IPC_UI_STATE,
  IPC_UI_STATE_KV_APPLY,
  IPC_UI_STATE_KV_CHANGED,
  IPC_UI_STATE_KV_CLEAR,
  IPC_UI_STATE_KV_SNAPSHOT,
  IPC_USER_ASK_ANSWER,
  IPC_USER_ASK_CANCEL,
  IPC_USER_ASK_SECURE_VALUES_DELETE,
  IPC_USER_ASK_SECURE_VALUES_RENAME,
  IPC_USER_ASK_SECURE_VALUES_LIST,
  IPC_USER_ASK_SECURE_VALUES_SYNC_GET,
  IPC_USER_ASK_SECURE_VALUES_SYNC_SET,
  IPC_USER_ASK_SECURE_VALUES_SYNC_ACTION,
  IPC_USER_ASK_SECURE_VALUES_SYNC_CHANGED,
  IPC_USER_ASK_CLOSED,
  IPC_USER_ASK_LIST,
  IPC_USER_ASK_OPENED,
  IPC_USER_ASK_POLICY_GET,
  IPC_USER_ASK_POLICY_SET,
  IPC_USER_ASK_UPDATED,
  IPC_VIEWER_WINDOW_ACT,
  IPC_VIEWER_WINDOW_CLOSED,
  IPC_VIEWER_WINDOW_MOVE,
  IPC_VIEWER_WINDOW_PREPARE,
  IPC_VOICE_CREATE_OPENAI_SESSION,
  IPC_VOICE_CREATE_XAI_SESSION,
  IPC_VOICE_GET_RUNTIME_STATE,
  IPC_VOICE_GET_SESSION_ERROR_STATE,
  IPC_VOICE_ORCHESTRATOR_ACTIVITY,
  IPC_VOICE_ORCHESTRATOR_CHAT,
  IPC_VOICE_ORCHESTRATOR_CONFIG,
  IPC_VOICE_PERSIST_TRANSCRIPT,
  IPC_VOICE_PREFERENCES_CHANGED,
  IPC_VOICE_REPORT_SESSION_ERROR,
  IPC_VOICE_REPORT_SESSION_ERROR_STATE,
  IPC_VOICE_RTC_GET_SHORTCUT,
  IPC_VOICE_RTC_SET_SHORTCUT,
  IPC_VOICE_RTC_TOGGLE,
  IPC_VOICE_RUNTIME_STATE,
  IPC_VOICE_SESSION_ERROR,
  IPC_VOICE_SESSION_ERROR_STATE,
  IPC_WEBSITE_GET_BASE_URL,
  IPC_SELF_HOST_GET_STATE,
  IPC_SELF_HOST_TAKE_PENDING_LINK,
  IPC_SELF_HOST_INSPECT_LINK,
  IPC_SELF_HOST_CONNECT,
  IPC_SELF_HOST_USE_DEFAULT,
  IPC_SELF_HOST_LIST_SERVERS,
  IPC_SELF_HOST_SWITCH_SERVER,
  IPC_SELF_HOST_REMOVE_SERVER,
  IPC_SELF_HOST_START_PAIRING,
  IPC_SELF_HOST_PAIRING_STATUS,
  IPC_SELF_HOST_CANCEL_PAIRING,
  IPC_SELF_HOST_PAIR_LINK,
  IPC_WINDOW_CLOSE,
  IPC_WINDOW_IS_MAXIMIZED,
  IPC_WINDOW_MAXIMIZE,
  IPC_WINDOW_MINIMIZE,
  IPC_WINDOW_SET_NATIVE_BUTTONS_VISIBLE,
  IPC_WINDOW_SHOW,
} from "./ipc-channels.js";

export type DesktopTelemetryState = {
  enabled: boolean;
  accountOffPending: boolean;
};

export type DesktopAnonymousCountsState = {
  available: boolean;
  enabled: boolean;
};

export type IpcPoint = { x: number; y: number };

export type IpcRect = { x: number; y: number; width: number; height: number };

export type CapturedScreenshot = {
  dataUrl: string;
  width: number;
  height: number;
};

export type RegionCaptureResult = {
  screenshot: CapturedScreenshot | null;
  window: {
    app: string;
    title: string;
    bounds: IpcRect;
  } | null;
};

export type WindowHighlightTone = "default" | "subtle";

export type DisplayReadFileResult =
  | {
      bytes: Uint8Array;
      sizeBytes: number;
      mimeType: string;
      truncated: boolean;
      missing: false;
    }
  | {
      missing: true;
      mimeType: string;
      path: string;
      reason?: DeviceFileMissingReason;
    };

export type DisplayPathStat = {
  kind: "file" | "directory";
  sizeBytes: number;
  mimeType: string;
  modifiedAt: number;
  deviceId?: string;
  deviceName?: string;
};

export type DisplayFolderListing = {
  path: string;
  entries: Array<{
    name: string;
    path: string;
    kind: "file" | "directory";
    sizeBytes: number;
    modifiedAt: number;
  }>;
  truncated: boolean;
  deviceName?: string;
};

export type CanvasHtmlEntry = {
  filePath: string;
  slug: string;
  title: string;
  createdAt: number;
};

export type DisplayTrashItem = {
  id: string;
  source: string;
  originalPath: string;
  trashPath: string;
  trashedAt: number;
  purgeAfter: number;
  requestId?: string;
  agentType?: string;
  conversationId?: string;
};

export type DisplayTrashPurgeResult = {
  checked: number;
  purged: number;
  skipped: number;
  errors: string[];
};

export type ShortcutRegistrationResult = {
  ok: boolean;
  requestedShortcut: string;
  activeShortcut: string;
  error?: string;
};

export type VoiceOrchestratorActivity = {
  requestId: string;
  kind: "status" | "tool-start" | "tool-end";
  statusText?: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
};

export type VoiceTranscriptPayload = {
  conversationId: string;
  role: "user" | "assistant";
  text: string;
  uiVisibility?: "visible" | "hidden";
  voiceSession?: { durationMs: number };
};

export type RealtimeVoiceSession =
  | {
      provider: "openai";
      clientSecret: string;
      model: string;
      voice: string;
      expiresAt?: number;
      sessionId?: string;
    }
  | {
      provider: "xai";
      clientSecret: string;
      model: string;
      voice: string;
      expiresAt?: number;
    };

export type OnDeviceDictationUnavailableReason =
  | "platform"
  | "missing-helper"
  | "unsupported"
  | "dictation-off"
  | "speech-denied"
  | "speech-restricted"
  | "no-usage-description"
  | "failed";

export type OnDeviceDictationStatus =
  | {
      available: true;
      engine: "analyzer" | "sfspeech";
      locale: string;
      locales: string[];
    }
  | {
      available: false;
      reason: OnDeviceDictationUnavailableReason;
      locales: string[];
    };

export type TranscriptWord = { w: string; s: number; e: number };

export type OnDeviceTranscript = { text: string; words: TranscriptWord[] };

export type DictationCaptureEvent = {
  captureId: string;
  event: "live" | "ended" | "failed";
  message?: string;
};

export type DictationToggle = {
  startId?: string;
  action?: "toggle" | "start" | "stop" | "cancel";
  source?: "companion";
};

export type RuntimeAvailabilitySnapshot = {
  connected: boolean;
  ready: boolean;
  reason?: string;
  pendingRuntimeRestart?: boolean;
};

export type PermissionStatus = {
  accessibility: boolean;
  screen: boolean;
  microphone: boolean;
  microphoneStatus:
    | "not-determined"
    | "granted"
    | "denied"
    | "restricted"
    | "unknown";
};

export type ResettablePermissionKind =
  | "accessibility"
  | "screen"
  | "microphone";

export type LockedComputerUseStatus = {
  ok: boolean;
  enabled: boolean;
  installed: boolean;
  active: boolean;
  locked: boolean;
  suppressedUntilManualUnlock: boolean;
  message: string;
  warnings: string[];
};

export type OkResult = { ok: boolean };

export type OkErrorResult = { ok: boolean; error?: string };

export type FileResult = { ok: boolean; path?: string; error?: string };

export type PromptPresetSummary = { id: string; name: string; agentId: string };

export type ReasoningEffortPreference = ReasoningEffortLevel;

export type LocalModelPreferences = {
  defaultModels: Record<string, string>;
  modelOverrides: Record<string, string>;
  assistantPropagatedAgents: string[];
  reasoningEfforts: Record<string, ReasoningEffortPreference>;
  stellaConversationModelOverrides: Record<string, string>;
  stellaConversationReasoningEfforts: Record<string, ReasoningEffortPreference>;
  agentRuntimeEngine: "default" | "claude_code_local" | "codex_cli";
  codexModel: string;
  codexModelExplicit: boolean;
  codexReasoningEffort: ReasoningEffortPreference;
  codexServiceTier: "standard" | "fast";
  claudeCodeModel: string;
  claudeCodeReasoningEffort: ReasoningEffortPreference;
  useNativeClaudeCodeRuntime: boolean;
  maxAgentConcurrency: number;
  imageGeneration: {
    provider: "stella" | "openai" | "openrouter" | "fal";
    model?: string;
  };
  realtimeVoice: RealtimeVoicePreferences;
  memoryEnabled: boolean;
  memoryChoice: boolean | null;
  /** Goes up with every write that changes these preferences, whoever makes it. */
  modelRevision: number;
  /** When `modelRevision` last went up. */
  modelChangedAt: number;
};

export type LocalLlmOAuthProviderSummary = {
  provider: string;
  label: string;
};

export type ConnectorConnectRequest = {
  requestId: string;
  id: string;
  name: string;
  description?: string;
  iconUrl?: string;
  category?: string;
  reason?: string;
  kind?: "integration" | "browser-extension";
  conversationId?: string;
};

export type ConnectorConnectUpdate = {
  requestId: string;
  phase:
    | "connecting"
    | "connected"
    | "declined"
    | "cancelled"
    | "timeout"
    | "error";
  message?: string;
};

export type MeetingStatus = {
  available: boolean;
  running?: boolean;
  recording?: boolean;
  paused?: boolean;
  sessionId?: string | null;
  startedAtMs?: number | null;
  segmentSeconds?: number;
  screenPermission?: boolean;
  micPermission?: boolean;
};

export type MeetingStartResult = {
  ok: boolean;
  sessionId?: string;
  dir?: string;
  segmentSeconds?: number;
  system?: boolean;
  mic?: boolean;
  startedAtMs?: number;
  reason?: string;
};

export type MeetingStopResult = {
  ok: boolean;
  sessionId?: string;
  dir?: string;
  durationMs?: number;
  systemSegments?: number;
  micSegments?: number;
  reason?: string;
};

export type NativeIntegrationAccount = {
  id: string;
  email?: string;
  label: string;
  primary: boolean;
  connected: boolean;
};

export type NativeIntegration = {
  id: string;
  name: string;
  category: string;
  auth: readonly string[];
  catalogToolCount: number;
  availability: "ready";
  provider: "google-workspace" | "oauth-catalog" | "backend-composio";
  localExecution?: "production-ready" | "incomplete";
  toolPrefix?: string;
  sourceUrl?: string;
  iconUrl?: string;
  description: string;
  connectable: boolean;
  oauthSetupStatus:
    | "ready"
    | "local_implementation_incomplete"
    | "missing_oauth_app"
    | "missing_backend_exchange"
    | "missing_callback_bridge";
  oauthSetupMessage: string;
  oauthSetupGroup?: {
    id: string;
    name: string;
  };
  oauthProviderTemplate?: boolean;
  enabled: boolean;
  enabledAt?: number;
  toolCount: number;
  actionCount?: number;
  multiAccount?: boolean;
  accounts?: NativeIntegrationAccount[];
};

type Invoke<Req extends unknown[], Res> = { req: Req; res: Res };

export type IpcInvokeContract = {
  [IPC_CLOUD_HOME_SCAN_LOCAL]: Invoke<
    [accountScope: string],
    LocalCloudHomeScan
  >;
  [IPC_CLOUD_HOME_GET_IMPORT_OWNERSHIP]: Invoke<
    [accountScope: string],
    CloudHomeImportOwnership
  >;
  [IPC_CLOUD_HOME_CONFIRM_IMPORT_OWNERSHIP]: Invoke<
    [accountScope: string],
    boolean
  >;
  [IPC_MEMORY_SYNC_GET_STATUS]: Invoke<[], MemorySyncStatus>;
  [IPC_MEMORY_SYNC_NOW]: Invoke<[], MemorySyncStatus>;
  [IPC_MEMORY_SYNC_ERASE_LOCAL]: Invoke<[], MemorySyncEraseResult>;
  [IPC_MEMORY_SYNC_SET_HELD]: Invoke<[payload: { held: boolean }], MemorySyncStatus>;
  [IPC_CLOUD_CONVERSATION_CACHE_RETAIN_ACCOUNT]: Invoke<
    [payload: { accountScope: string }],
    CloudConversationCachePurgeResult
  >;
  [IPC_CLOUD_CONVERSATION_CACHE_ACTIVATE_AUTHORITY]: Invoke<
    [authority: CloudConversationCacheLifecycleAuthority],
    CloudConversationCachePurgeResult
  >;
  [IPC_CLOUD_CONVERSATION_CACHE_READ]: Invoke<
    [authority: CloudConversationCacheAuthority],
    CloudConversationCacheSnapshot | null
  >;
  [IPC_CLOUD_CONVERSATION_CACHE_REPLACE]: Invoke<
    [input: CloudConversationCacheReplaceInput],
    CloudConversationCacheReplaceResult
  >;
  [IPC_CLOUD_CONVERSATION_CACHE_PURGE_CONVERSATION]: Invoke<
    [authority: CloudConversationCacheAuthority],
    CloudConversationCachePurgeResult
  >;

  [IPC_WINDOW_IS_MAXIMIZED]: Invoke<[], boolean>;
  [IPC_UI_GET_STATE]: Invoke<[], UiState>;
  [IPC_UI_SET_STATE]: Invoke<[partial: Partial<UiState>], UiState>;
  [IPC_APP_HARD_RESET]: Invoke<[], OkResult>;
  [IPC_THEME_LIST_INSTALLED]: Invoke<[], unknown[]>;
  [IPC_WEBSITE_GET_BASE_URL]: Invoke<[], string>;
  [IPC_SELF_HOST_GET_STATE]: Invoke<[], DesktopServerState>;
  [IPC_SELF_HOST_TAKE_PENDING_LINK]: Invoke<[], string | null>;
  [IPC_SELF_HOST_INSPECT_LINK]: Invoke<[text: string], SelfHostInspectResult>;
  [IPC_SELF_HOST_CONNECT]: Invoke<[text: string], SelfHostConnectResult>;
  [IPC_SELF_HOST_USE_DEFAULT]: Invoke<[], SelfHostConnectResult>;
  [IPC_SELF_HOST_LIST_SERVERS]: Invoke<[], DesktopServerEntry[]>;
  [IPC_SELF_HOST_SWITCH_SERVER]: Invoke<[serverId: string], SelfHostSwitchResult>;
  [IPC_SELF_HOST_REMOVE_SERVER]: Invoke<[serverId: string], OkResult>;
  [IPC_SELF_HOST_START_PAIRING]: Invoke<[], SelfHostPairingStartResult>;
  [IPC_SELF_HOST_PAIRING_STATUS]: Invoke<[pairingId: string], SelfHostPairingStatusResult>;
  [IPC_SELF_HOST_CANCEL_PAIRING]: Invoke<[pairingId: string], OkResult>;

  [IPC_DISPLAY_READ_FILE]: Invoke<
    [
      payload: {
        filePath: string;
        conversationId?: string | null;
        maxBytes?: number;
      },
    ],
    DisplayReadFileResult
  >;
  [IPC_DISPLAY_MEDIA_SOURCE]: Invoke<
    [payload: { filePath: string }],
    DeviceFileSource
  >;
  [IPC_DISPLAY_STAT_PATH]: Invoke<
    [payload: { filePath: string; conversationId?: string | null }],
    DisplayPathStat
  >;
  [IPC_DISPLAY_LIST_FOLDER]: Invoke<
    [payload: { filePath: string; conversationId?: string | null }],
    DisplayFolderListing
  >;
  [IPC_DISPLAY_LIST_CANVAS_HTML]: Invoke<[], CanvasHtmlEntry[]>;
  [IPC_DISPLAY_OPEN_SHARED_CANVAS]: Invoke<
    [payload: { url: string }],
    ({ kind: "canvas-html" } & CanvasHtmlEntry) | null
  >;
  [IPC_DISPLAY_CANVAS_FILE_URL]: Invoke<
    [payload: { filePath: string }],
    | { url: string; actions?: import("../canvas-actions.js").CanvasAction[] }
    | { missing: true; message?: string }
  >;
  [IPC_DISPLAY_CANVAS_HTML_URL]: Invoke<
    [payload: { html: string; drivePath?: string }],
    { url: string }
  >;
  [IPC_DISPLAY_CANVAS_DRIVE_URL]: Invoke<
    [payload: { drivePath: string; version?: string; forceRefresh?: boolean }],
    { url: string; actions?: import("../canvas-actions.js").CanvasAction[]; version?: string }
  >;
  [IPC_DISPLAY_TRASH_LIST]: Invoke<
    [],
    { items: DisplayTrashItem[]; errors: string[] }
  >;
  [IPC_DISPLAY_TRASH_FORCE_DELETE]: Invoke<
    [payload: { id?: string; all?: boolean }],
    DisplayTrashPurgeResult
  >;
  [IPC_OFFICE_PREVIEW_LIST]: Invoke<
    [options: { conversationId?: string | null }],
    OfficePreviewSnapshot[]
  >;
  [IPC_OFFICE_PREVIEW_START]: Invoke<
    [payload: { filePath: string; conversationId?: string | null }],
    OfficePreviewRef
  >;
  [IPC_CHAT_EVIDENCE_CARDS]: Invoke<
    [payload: { filePaths: string[] }],
    EvidenceCardSet
  >;
  [IPC_CHAT_EVIDENCE_DRIVE_CARDS]: Invoke<
    [payload: { files: DriveEvidenceSource[] }],
    EvidenceCard[]
  >;

  [IPC_EXECUTION_ANSWER_REMOTE_REQUEST]: Invoke<
    [payload: { allow: boolean }],
    { allow: boolean }
  >;
  [IPC_EXECUTION_PENDING_REMOTE_REQUEST]: Invoke<
    [],
    { requestedAt: number; requesterLabel?: string } | null
  >;
  [IPC_APP_SOURCE_GET_STATE]: Invoke<[], AppSourceState | null>;
  [IPC_APP_SOURCE_APPLY]: Invoke<[name: string], AppSourceActionResult>;
  [IPC_APP_SOURCE_UNDO]: Invoke<[sha: string], AppSourceActionResult>;
  [IPC_APP_SOURCE_APPLY_UPSTREAM]: Invoke<[], AppSourceActionResult>;
  [IPC_APP_SOURCE_SKIP]: Invoke<[key: string], AppSourceActionResult>;
  [IPC_APP_SOURCE_SET_AUTO_UPDATE]: Invoke<[on: boolean], AppSourceActionResult>;

  [IPC_CHAT_CONTEXT_GET]: Invoke<[], ChatContext | null>;
  [IPC_SCREENSHOT_CAPTURE]: Invoke<
    [point?: IpcPoint],
    CapturedScreenshot | null
  >;
  [IPC_REGION_PREPARE_SELECTION]: Invoke<
    [selection: IpcRect],
    { screenshot: CapturedScreenshot | null; window: null } | null
  >;
  [IPC_REGION_GET_WINDOW_CAPTURE]: Invoke<
    [point: IpcPoint],
    { bounds: IpcRect; thumbnail: string; result: RegionCaptureResult } | null
  >;
  [IPC_CAPTURE_BEGIN_REGION_CAPTURE]: Invoke<
    [],
    { ok: true } | { cancelled: true }
  >;

  [IPC_VOICE_ORCHESTRATOR_CHAT]: Invoke<
    [
      payload: {
        requestId: string;
        conversationId: string;
        message: string;
      },
    ],
    string
  >;
  [IPC_VOICE_ORCHESTRATOR_CONFIG]: Invoke<
    [payload: { conversationId: string }],
    RuntimeVoiceOrchestratorConfig
  >;
  [IPC_VOICE_CREATE_OPENAI_SESSION]: Invoke<
    [payload: { instructions?: string }],
    | Extract<RealtimeVoiceSession, { provider: "openai" }>
    | VoiceProviderSessionRefusal
  >;
  [IPC_VOICE_CREATE_XAI_SESSION]: Invoke<
    [payload: { instructions?: string }],
    | Extract<RealtimeVoiceSession, { provider: "xai" }>
    | VoiceProviderSessionRefusal
  >;
  [IPC_VOICE_GET_RUNTIME_STATE]: Invoke<[], VoiceRuntimeSnapshot>;
  [IPC_VOICE_RTC_SET_SHORTCUT]: Invoke<
    [shortcut: string],
    ShortcutRegistrationResult
  >;
  [IPC_VOICE_RTC_GET_SHORTCUT]: Invoke<[], string>;
  [IPC_VOICE_GET_SESSION_ERROR_STATE]: Invoke<[], string>;

  [IPC_DICTATION_GET_SHORTCUT]: Invoke<[], string>;
  [IPC_DICTATION_SET_SHORTCUT]: Invoke<
    [shortcut: string],
    ShortcutRegistrationResult
  >;
  [IPC_DICTATION_GET_SOUND_EFFECTS_ENABLED]: Invoke<[], boolean>;
  [IPC_DICTATION_SET_SOUND_EFFECTS_ENABLED]: Invoke<
    [enabled: boolean],
    { enabled: boolean }
  >;
  [IPC_DICTATION_HAS_OPENROUTER_KEY]: Invoke<[], boolean>;
  [IPC_DICTATION_TRANSCRIBE_WITH_OPENROUTER]: Invoke<
    [payload: { requestId: string; wav: ArrayBuffer }],
    { text: string }
  >;
  [IPC_DICTATION_CAPTURE_READY]: Invoke<
    [payload: { ready: boolean }],
    { native: boolean }
  >;
  [IPC_DICTATION_CAPTURE_OPEN]: Invoke<
    [payload: { captureId: string }],
    { ok: boolean }
  >;
  [IPC_DICTATION_ON_DEVICE_STATUS]: Invoke<
    [payload: { locales: string[] }],
    OnDeviceDictationStatus
  >;
  [IPC_DICTATION_ON_DEVICE_START]: Invoke<
    [payload: { sessionId: string; locales: string[] }],
    { ok: true }
  >;
  [IPC_DICTATION_ON_DEVICE_FINISH]: Invoke<
    [payload: { sessionId: string }],
    OnDeviceTranscript
  >;
  [IPC_DICTATION_ON_DEVICE_TRANSCRIBE_FILE]: Invoke<
    [payload: { wav: ArrayBuffer; locales: string[] }],
    OnDeviceTranscript
  >;
  [IPC_SHOW_STELLA_STATUS]: Invoke<[], ShowStellaStatus>;
  [IPC_SHOW_STELLA_TOGGLE]: Invoke<[], { ok: boolean }>;
  [IPC_SHOW_STELLA_READ_AUDIO]: Invoke<
    [payload: { captureId: string }],
    ArrayBuffer | null
  >;
  [IPC_SHOW_STELLA_BUILD]: Invoke<
    [payload: { captureId: string; transcript: ShowStellaTranscript }],
    ShowStellaBuildResult
  >;
  [IPC_SHOW_STELLA_RECORDER_STOPPED]: Invoke<
    [payload: ShowStellaRecorderResult],
    { ok: true }
  >;
  [IPC_SHOW_STELLA_REVIEW]: Invoke<[payload: ShowStellaReviewAction], { ok: boolean }>;
  [IPC_SHOW_STELLA_PENDING]: Invoke<
    [],
    { recordings: ShowStellaRecorded[]; sends: ShowStellaSendRequest[] }
  >;
  [IPC_SHOW_STELLA_SENT]: Invoke<
    [payload: { requestId: string; ok: boolean }],
    { ok: true }
  >;

  [IPC_COMPANION_GET_STATE]: Invoke<[], CompanionState | null>;
  [IPC_BACKEND_LIVE_WATCH]: Invoke<[request: BackendLiveWatchRequest], boolean>;

  [IPC_VIEWER_WINDOW_PREPARE]: Invoke<
    [request: { background: string }],
    ViewerWindowTicket | null
  >;
  [IPC_COMPANION_GET_VISIBLE]: Invoke<[], CompanionVisibility>;
  [IPC_COMPANION_SET_VISIBLE]: Invoke<[visible: boolean], CompanionVisibility>;

  [IPC_AGENT_SEND_INPUT]: Invoke<
    [
      payload: {
        conversationId: string;
        threadId: string;
        message: string;
        metadata?: Record<string, unknown>;
      },
    ],
    { delivered: boolean }
  >;

  [IPC_DEVICE_GET_ID]: Invoke<[], string | null>;
  [IPC_HOST_CONFIGURE_RUNTIME]: Invoke<
    [config: { backendUrl: string }],
    { deviceId: string | null }
  >;
  [IPC_AUTH_GET_SESSION]: Invoke<
    [options?: { allowCached?: boolean }],
    AuthSessionSnapshot
  >;
  [IPC_AUTH_GET_CHALLENGE_TOKEN]: Invoke<[], string | undefined>;
  [IPC_AUTH_SIGN_OUT]: Invoke<[options?: SignOutOptions], OkResult>;
  [IPC_AUTH_GET_ACCOUNT_HINT]: Invoke<[], AccountHint | null>;
  [IPC_AUTH_FORGET_ACCOUNT_HINT]: Invoke<[], OkResult>;
  [IPC_AUTH_DELETE_USER]: Invoke<[], { ok: true; scheduled?: boolean }>;
  [IPC_AUTH_APPLY_SESSION_TOKEN]: Invoke<
    [payload: { sessionToken: string }],
    OkResult
  >;
  [IPC_AUTH_GET_TOKEN]: Invoke<[options?: { forceRefresh?: boolean }], string | null>;
  [IPC_AUTH_REVOKE_SESSIONS]: Invoke<[], OkResult>;
  [IPC_AUTH_LIST_SESSIONS]: Invoke<[], AccountSessionSummary[]>;
  [IPC_AUTH_REVOKE_SESSION]: Invoke<
    [payload: { sessionId: string }],
    OkResult
  >;
  [IPC_HOST_SET_CLOUD_SYNC]: Invoke<[payload: { enabled: boolean }], OkResult>;
  [IPC_APP_QUIT_FOR_RESTART]: Invoke<[], OkResult>;
  [IPC_PERMISSIONS_GET_STATUS]: Invoke<[], PermissionStatus>;
  [IPC_PERMISSIONS_OPEN_SETTINGS]: Invoke<[payload: { kind: string }], void>;
  [IPC_PERMISSIONS_REQUEST]: Invoke<
    [payload: { kind: string }],
    { granted: boolean; alreadyGranted: boolean; openedSettings?: boolean }
  >;
  [IPC_PERMISSIONS_RESET_MICROPHONE]: Invoke<[], OkResult>;
  [IPC_PERMISSIONS_RESET]: Invoke<
    [payload: { kind: ResettablePermissionKind }],
    OkResult
  >;
  [IPC_SHELL_SAVE_FILE_AS]: Invoke<
    [payload: { sourcePath: string; defaultName?: string }],
    { ok: boolean; path?: string; canceled?: boolean; error?: string }
  >;
  [IPC_SHELL_LIST_OPENERS]: Invoke<
    [payload: { filePath: string }],
    { openers: ExternalOpener[] }
  >;
  [IPC_SHELL_OPEN_WITH]: Invoke<
    [payload: { filePath: string; openerId: string }],
    OkErrorResult
  >;
  [IPC_SHELL_OPEN_PATH]: Invoke<[payload: { filePath: string }], OkErrorResult>;

  [IPC_PREFERENCES_GET_PREVENT_SLEEP]: Invoke<[], boolean>;
  [IPC_PREFERENCES_SET_PREVENT_SLEEP]: Invoke<
    [enabled: boolean],
    { enabled: boolean }
  >;
  [IPC_PREFERENCES_GET_LOCKED_COMPUTER_USE]: Invoke<
    [],
    LockedComputerUseStatus
  >;
  [IPC_PREFERENCES_SET_LOCKED_COMPUTER_USE]: Invoke<
    [enabled: boolean],
    LockedComputerUseStatus
  >;
  [IPC_PREFERENCES_GET_MESSAGE_SOUND]: Invoke<[], MessageSoundPreferences>;
  [IPC_PREFERENCES_SET_MESSAGE_SOUND]: Invoke<
    [patch: Partial<MessageSoundPreferences>],
    MessageSoundPreferences
  >;
  [IPC_SYSTEM_IS_QUIET]: Invoke<[], boolean>;
  [IPC_PREFERENCES_GET_TELEMETRY]: Invoke<[], DesktopTelemetryState>;
  [IPC_PREFERENCES_SET_TELEMETRY]: Invoke<
    [
      enabled: boolean,
      options?: { accountOffPending?: boolean; mirrorAccount?: boolean },
    ],
    DesktopTelemetryState
  >;
  [IPC_ANONYMOUS_COUNTS_GET]: Invoke<[], DesktopAnonymousCountsState>;
  [IPC_ANONYMOUS_COUNTS_SET]: Invoke<
    [enabled: boolean],
    DesktopAnonymousCountsState
  >;
  [IPC_ANONYMOUS_COUNTS_RECORD]: Invoke<[request: AnonymousCountRequest], void>;
  [IPC_APP_RELEASE_INFO]: Invoke<[], { appVersion: string; platform: string }>;
  [IPC_INSTALL_SOURCE_GUIDE]: Invoke<[], InstallGuide | null>;
  [IPC_PREFERENCES_GET_READ_ALOUD]: Invoke<[], boolean>;
  [IPC_PREFERENCES_SET_READ_ALOUD]: Invoke<
    [enabled: boolean],
    { enabled: boolean }
  >;
  [IPC_PREFERENCES_GET_ONBOARDING_COMPLETED]: Invoke<[], boolean>;
  [IPC_PREFERENCES_SET_ONBOARDING_COMPLETED]: Invoke<
    [completed: boolean],
    { completed: boolean }
  >;
  [IPC_PREFERENCES_GET_WAKE_WORD]: Invoke<[], boolean>;
  [IPC_PREFERENCES_SET_WAKE_WORD]: Invoke<
    [enabled: boolean],
    { enabled: boolean }
  >;
  [IPC_GLOBAL_SHORTCUTS_SET_SUSPENDED]: Invoke<
    [suspended: boolean],
    { supported: boolean; suspended: boolean }
  >;
  [IPC_DIAGNOSTICS_RECORD_HEAP_TRACE]: Invoke<
    [payload: { durationMs?: number }],
    FileResult
  >;
  [IPC_DIAGNOSTICS_OPEN_LOGS]: Invoke<[], FileResult>;
  [IPC_DIAGNOSTICS_EXPORT_LOGS]: Invoke<[], FileResult>;
  [IPC_PROMPT_PRESETS_LIST]: Invoke<
    [agentId: string],
    { presets: PromptPresetSummary[]; selectedId: string }
  >;
  [IPC_PROMPT_PRESETS_READ]: Invoke<
    [agentId: string, presetId: string],
    (PromptPresetSummary & { content: string }) | null
  >;
  [IPC_PROMPT_PRESETS_SAVE]: Invoke<
    [
      payload: {
        agentId: string;
        id?: string;
        name: string;
        content: string;
        select?: boolean;
      },
    ],
    { ok: true; preset: PromptPresetSummary } | { ok: false; error: string }
  >;
  [IPC_PROMPT_PRESETS_DELETE]: Invoke<
    [agentId: string, presetId: string],
    { ok: boolean; selectedId: string }
  >;
  [IPC_PROMPT_PRESETS_SELECT]: Invoke<
    [agentId: string, presetId: string],
    { ok: boolean; selectedId: string }
  >;
  [IPC_CUSTOMIZATIONS_RESET]: Invoke<
    [],
    {
      ok: boolean;
      movedEntries: string[];
      trashDir?: string | null;
      error?: string;
    }
  >;
  [IPC_PREFERENCES_GET_MODELS]: Invoke<[], LocalModelPreferences | null>;
  [IPC_PREFERENCES_SET_MODELS]: Invoke<
    [payload: Partial<LocalModelPreferences>],
    LocalModelPreferences | null
  >;
  /** Saves `payload` only while the preferences are still at `revision`. */
  [IPC_PREFERENCES_SET_MODELS_AT]: Invoke<
    [payload: Partial<LocalModelPreferences>, revision: number],
    { applied: boolean; preferences: LocalModelPreferences } | null
  >;
  [IPC_CHATGPT_LIST_MODELS]: Invoke<
    [],
    {
      source: "account" | "catalog";
      models: Array<{ id: string; name: string }>;
    }
  >;
  [IPC_PREFERENCES_LIST_CLAUDE_CODE_MODELS]: Invoke<
    [],
    {
      models: Array<{
        id: string;
        displayName: string;
        description?: string;
        source: "alias" | "anthropic";
      }>;
    }
  >;
  [IPC_PREFERENCES_LIST_MODELS]: Invoke<
    [options?: { forceRefresh?: boolean; discoverLocalModels?: boolean }],
    RuntimeModelCatalogSnapshot
  >;

  [IPC_LLM_CREDENTIALS_LIST]: Invoke<[], LocalLlmCredentialSummary[]>;
  [IPC_LLM_CREDENTIALS_LIST_OAUTH_PROVIDERS]: Invoke<
    [],
    LocalLlmOAuthProviderSummary[]
  >;
  [IPC_LLM_CREDENTIALS_LIST_OAUTH]: Invoke<[], LocalLlmCredentialSummary[]>;
  [IPC_LLM_CREDENTIALS_LOGIN_OAUTH]: Invoke<
    [payload: { provider: string }],
    LocalLlmCredentialSummary
  >;
  [IPC_LLM_CREDENTIALS_CANCEL_OAUTH]: Invoke<
    [payload: { provider: string }],
    { canceled: boolean }
  >;
  [IPC_LLM_CREDENTIALS_VALIDATE_OAUTH]: Invoke<
    [payload: { provider: string }],
    { connected: boolean; needsReauth: boolean }
  >;
  [IPC_LLM_CREDENTIALS_DELETE_OAUTH]: Invoke<
    [payload: { provider: string }],
    { removed: boolean }
  >;
  [IPC_ANTIGRAVITY_STATUS]: Invoke<[], AntigravityStatus>;
  [IPC_ANTIGRAVITY_SIGN_IN]: Invoke<[], AntigravityStatus>;
  [IPC_ANTIGRAVITY_ANSWER]: Invoke<[payload: { loginId: string; code: string }], void>;
  [IPC_ANTIGRAVITY_CANCEL]: Invoke<[], { canceled: boolean }>;
  [IPC_ANTIGRAVITY_SIGN_OUT]: Invoke<[], AntigravityStatus>;
  [IPC_LLM_CREDENTIALS_SAVE]: Invoke<
    [payload: { provider: string; label: string; plaintext: string }],
    LocalLlmCredentialSummary
  >;
  [IPC_LLM_CREDENTIALS_DELETE]: Invoke<
    [payload: { provider: string }],
    { removed: boolean }
  >;
  [IPC_CLAUDE_ACCOUNTS_LIST]: Invoke<[], ClaudeLocalAccountsState>;
  [IPC_CLAUDE_ACCOUNTS_INSTALL_CLI]: Invoke<[], ClaudeCliInstallResult>;
  [IPC_CLAUDE_ACCOUNTS_START_LOGIN]: Invoke<
    [payload: { configId?: string; email?: string }],
    ClaudeLocalLoginStart
  >;
  [IPC_CLAUDE_ACCOUNTS_WAIT_LOGIN]: Invoke<
    [payload: { loginId: string }],
    ClaudeLocalConfig
  >;
  [IPC_CLAUDE_ACCOUNTS_FINISH_LOGIN]: Invoke<
    [payload: { loginId: string; code: string }],
    ClaudeLocalConfig
  >;
  [IPC_CLAUDE_ACCOUNTS_CANCEL_LOGIN]: Invoke<
    [payload: { loginId: string }],
    { canceled: boolean }
  >;
  [IPC_CLAUDE_ACCOUNTS_SIGN_OUT]: Invoke<
    [payload: { configId: string }],
    { ok: true }
  >;
  [IPC_ENGINE_ACCOUNTS_CONNECT_CHATGPT_CLOUD]: Invoke<
    [
      payload: {
        accountId?: string;
        clientId?: string;
        enablePlanUsage?: boolean;
      },
    ],
    { accountId: string; planUsage: boolean }
  >;
  [IPC_ENGINE_ACCOUNTS_CANCEL_CONNECT_CHATGPT_CLOUD]: Invoke<
    [],
    { canceled: boolean }
  >;
  [IPC_CHATGPT_LIST_PROFILES]: Invoke<[], ChatGptProfilesState>;
  [IPC_CHATGPT_SIGN_IN]: Invoke<
    [
      payload: {
        profileId?: string;
        sharedClientId?: string;
        enablePlanUsage?: boolean;
      },
    ],
    ChatGptProfileSummary
  >;
  [IPC_CHATGPT_CANCEL_SIGN_IN]: Invoke<[], { canceled: boolean }>;
  [IPC_CHATGPT_SET_ACTIVE]: Invoke<
    [payload: { profileId: string }],
    { ok: true }
  >;
  [IPC_CHATGPT_SIGN_OUT]: Invoke<
    [payload: { profileId: string }],
    { revoked: boolean }
  >;
  [IPC_CHATGPT_REMOVE]: Invoke<
    [payload: { profileId: string }],
    { revoked: boolean }
  >;

  [IPC_USER_ASK_LIST]: Invoke<[], readonly UserAsk[]>;
  [IPC_USER_ASK_ANSWER]: Invoke<
    [answer: UserAskAnswer],
    { ok: boolean; late?: boolean; error?: string }
  >;
  [IPC_USER_ASK_CANCEL]: Invoke<
    [payload: { askId: string; revision?: number; reason?: string }],
    OkErrorResult
  >;
  [IPC_USER_ASK_SECURE_VALUES_LIST]: Invoke<
    [],
    readonly UserAskStoredSecureValue[]
  >;
  [IPC_USER_ASK_SECURE_VALUES_DELETE]: Invoke<
    [payload: { id?: string; all?: boolean }],
    { ok: boolean; deleted: number }
  >;
  [IPC_USER_ASK_SECURE_VALUES_RENAME]: Invoke<
    [payload: { id: string; label: string }],
    OkErrorResult
  >;
  [IPC_USER_ASK_SECURE_VALUES_SYNC_GET]: Invoke<[], SavedValuesSyncStatus>;
  [IPC_USER_ASK_SECURE_VALUES_SYNC_ACTION]: Invoke<
    [payload: SavedValuesSyncAction],
    { ok: boolean; error?: string }
  >;
  [IPC_USER_ASK_SECURE_VALUES_SYNC_SET]: Invoke<
    [payload: { enabled: boolean }],
    SavedValuesSyncStatus
  >;
  [IPC_USER_ASK_POLICY_GET]: Invoke<[], UserAskEscalationPolicy>;
  [IPC_USER_ASK_POLICY_SET]: Invoke<
    [policy: UserAskEscalationPolicy],
    UserAskEscalationPolicy
  >;
  [IPC_CONNECTOR_CONNECT_RESPOND]: Invoke<
    [payload: { requestId: string; action: "accept" | "decline" | "cancel" }],
    OkErrorResult
  >;

  [IPC_BROWSER_VIEW_GET_STATE]: Invoke<[], BrowserViewState>;
  [IPC_BROWSER_VIEW_CONNECT]: Invoke<
    [
      payload?: {
        reconnect?: boolean;
      },
    ],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_SHOW]: Invoke<
    [layout: BrowserViewLayout],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_SET_OWNER_SCOPE]: Invoke<
    [payload?: { ownerId?: string }],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_SET_LAYOUT]: Invoke<
    [layout: BrowserViewLayout],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_HIDE]: Invoke<[], BrowserViewState>;
  [IPC_BROWSER_VIEW_CREATE_TAB]: Invoke<
    [payload?: { url?: string; ownerId?: string; activate?: boolean }],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_SELECT_TAB]: Invoke<
    [payload: { tabId: string; ownerId?: string; activate?: boolean }],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_CLOSE_TAB]: Invoke<
    [payload: { tabId: string; ownerId?: string }],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_NAVIGATE]: Invoke<
    [payload: { tabId: string; url: string; ownerId?: string }],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_GO_BACK]: Invoke<
    [payload: { tabId: string; ownerId?: string }],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_GO_FORWARD]: Invoke<
    [payload: { tabId: string; ownerId?: string }],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_RELOAD]: Invoke<
    [payload: { tabId: string; ownerId?: string }],
    BrowserViewState
  >;
  [IPC_BROWSER_VIEW_REQUEST_EXTENSION_CONNECT]: Invoke<[], BrowserViewState>;
  [IPC_BROWSER_EXTENSION_GET_CLIENTS]: Invoke<[], BrowserExtensionClientsState>;
  [IPC_BROWSER_EXTENSION_SET_ROUTING]: Invoke<
    [payload: BrowserExtensionRouting],
    BrowserExtensionClientsState
  >;

  [IPC_MEDIA_SAVE_OUTPUT]: Invoke<
    [payload: { url: string; fileName: string }],
    FileResult
  >;
  [IPC_MEDIA_COPY_IMAGE]: Invoke<
    [payload: { pngBase64: string }],
    OkErrorResult
  >;
  [IPC_CLIPBOARD_WRITE_TEXT]: Invoke<[payload: { text: string }], OkErrorResult>;
  [IPC_MEDIA_COPY_ATTACHMENT]: Invoke<
    [
      payload: {
        path?: string;
        url?: string;
        mimeType?: string;
        kind?: string;
        name?: string;
      },
    ],
    { ok: boolean; mode?: "image" | "path"; error?: string }
  >;

  [IPC_MEETINGS_STATUS]: Invoke<[], MeetingStatus>;
  [IPC_MEETINGS_START]: Invoke<
    [payload: { sessionId?: string; segmentSeconds?: number }],
    MeetingStartResult
  >;
  [IPC_MEETINGS_PAUSE]: Invoke<[], OkResult>;
  [IPC_MEETINGS_RESUME]: Invoke<[], OkResult>;
  [IPC_MEETINGS_STOP]: Invoke<[], MeetingStopResult>;
  [IPC_MEETINGS_OPEN_FOLDER]: Invoke<
    [payload: { sessionId?: string }],
    OkResult
  >;

  [IPC_SCHEDULE_LIST_CRON_JOBS]: Invoke<[], LocalCronJobRecord[]>;
  [IPC_SCHEDULE_LIST_HEARTBEATS]: Invoke<[], LocalHeartbeatConfigRecord[]>;
  [IPC_SCHEDULE_LIST_CONVERSATION_EVENTS]: Invoke<
    [payload: { conversationId: string; maxItems?: number }],
    ScheduledConversationEvent[]
  >;
  [IPC_SCHEDULE_RUN_CRON_JOB]: Invoke<[payload: { jobId: string }], unknown>;
  [IPC_SCHEDULE_REMOVE_CRON_JOB]: Invoke<[payload: { jobId: string }], boolean>;
  [IPC_SCHEDULE_UPDATE_CRON_JOB]: Invoke<
    [payload: { jobId: string; patch: LocalCronJobUpdatePatch }],
    LocalCronJobRecord | null
  >;
  [IPC_SCHEDULE_UPSERT_HEARTBEAT]: Invoke<
    [payload: LocalHeartbeatUpsertInput],
    LocalHeartbeatConfigRecord
  >;
  [IPC_SCHEDULE_RUN_HEARTBEAT]: Invoke<
    [payload: { conversationId: string }],
    unknown
  >;

  [IPC_LOCAL_CHAT_GET_OR_CREATE_ID]: Invoke<[], string>;
  [IPC_LOCAL_CHAT_SET_ACTIVE_ID]: Invoke<
    [payload: { conversationId: string }],
    { ok: true }
  >;
  [IPC_LOCAL_CHAT_LIST_MESSAGES]: Invoke<
    [payload: { conversationId: string; maxVisibleMessages?: number }],
    LocalChatMessageWindow
  >;
  [IPC_LOCAL_CHAT_LIST_MESSAGES_BEFORE]: Invoke<
    [
      payload: {
        conversationId: string;
        beforeTimestampMs: number;
        beforeId: string;
        maxVisibleMessages?: number;
      },
    ],
    LocalChatMessageWindow
  >;
  [IPC_LOCAL_CHAT_LIST_MESSAGES_AFTER]: Invoke<
    [
      payload: {
        conversationId: string;
        afterTimestampMs: number;
        afterId: string;
        afterSequence?: number;
        maxVisibleMessages?: number;
      },
    ],
    LocalChatMessageWindow
  >;
  [IPC_LOCAL_CHAT_LIST_ACTIVITY]: Invoke<
    [
      payload: {
        conversationId: string;
        limit?: number;
        beforeTimestampMs?: number;
        beforeId?: string;
      },
    ],
    { activities: EventRecord[] }
  >;
  [IPC_LOCAL_CHAT_LIST_LINEAGE_MESSAGES]: Invoke<
    [
      payload: {
        conversationId: string;
        root: ConversationFocusRoot;
        beforeSequence?: number;
        limit?: number;
      },
    ],
    LocalChatLineageWindow
  >;
  [IPC_LOCAL_CHAT_LIST_MODEL_USAGE]: Invoke<
    [
      payload: {
        fromMs?: number;
        toMs?: number;
        conversationId?: string;
        threadId?: string;
        limit?: number;
      },
    ],
    LocalModelUsagePage
  >;
  [IPC_LOCAL_CHAT_LIST_FILES]: Invoke<
    [
      payload: {
        conversationId: string;
        limit?: number;
        beforeTimestampMs?: number;
        beforeId?: string;
      },
    ],
    { files: EventRecord[] }
  >;

  [IPC_NATIVE_INTEGRATIONS_LIST]: Invoke<[], NativeIntegration[]>;
  [IPC_NATIVE_INTEGRATIONS_ENABLE]: Invoke<
    [payload: { id: string }],
    NativeIntegration
  >;
  [IPC_NATIVE_INTEGRATIONS_DISABLE]: Invoke<
    [payload: { id: string }],
    NativeIntegration
  >;
  [IPC_NATIVE_INTEGRATIONS_ADD_ACCOUNT]: Invoke<
    [payload: { id: string }],
    NativeIntegration
  >;
  [IPC_NATIVE_INTEGRATIONS_SET_PRIMARY_ACCOUNT]: Invoke<
    [payload: { id: string; account: string }],
    NativeIntegration
  >;
  [IPC_NATIVE_INTEGRATIONS_REMOVE_ACCOUNT]: Invoke<
    [payload: { id: string; account: string }],
    NativeIntegration
  >;

  [IPC_PI_CHAT_REQUEST]: Invoke<[request: PiChatRequest], unknown>;
};

export type IpcSyncContract = {
  [IPC_UI_STATE_KV_SNAPSHOT]: { req: []; res: UiStateSnapshot };
};

export type IpcSendContract = {
  [IPC_BACKEND_LIVE_UNWATCH]: [request: BackendLiveUnwatchRequest];
  [IPC_BACKEND_LIVE_ACCOUNT]: [subject: string | null];
  [IPC_BACKEND_LIVE_NUDGE]: [];
  [IPC_UI_STATE_KV_APPLY]: [changes: Record<string, string | null>];
  [IPC_UI_STATE_KV_CLEAR]: [];
  [IPC_DISPLAY_SET_SELECTED_DEVICE]: [deviceId: string | null];
  [IPC_WINDOW_MINIMIZE]: [];
  [IPC_WINDOW_MAXIMIZE]: [];
  [IPC_WINDOW_CLOSE]: [];
  [IPC_WINDOW_SHOW]: [target?: "full"];
  [IPC_WINDOW_SET_NATIVE_BUTTONS_VISIBLE]: [visible: boolean];
  [IPC_APP_SET_READY]: [ready: boolean];
  [IPC_APP_RELOAD]: [];
  [IPC_APP_RELAUNCH]: [];
  [IPC_CHAT_CONTEXT_SET]: [context: ChatContext | null];
  [IPC_CHAT_CONTEXT_REMOVE_SCREENSHOT]: [index: number];
  [IPC_REGION_SELECT]: [selection: IpcRect];
  [IPC_REGION_COMMIT_PREPARED]: [result: RegionCaptureResult | null];
  [IPC_REGION_CLICK]: [point: IpcPoint];
  [IPC_REGION_CANCEL]: [];
  [IPC_OVERLAY_SET_INTERACTIVE]: [interactive: boolean];
  [IPC_OVERLAY_HIDE_WINDOW_HIGHLIGHT]: [];
  [IPC_OVERLAY_PREVIEW_WINDOW_HIGHLIGHT_AT_POINT]: [point: IpcPoint];
  [IPC_VOICE_RTC_TOGGLE]: [];
  [IPC_VOICE_PERSIST_TRANSCRIPT]: [payload: VoiceTranscriptPayload];
  [IPC_VOICE_RUNTIME_STATE]: [state: VoiceRuntimeSnapshot];
  [IPC_VOICE_REPORT_SESSION_ERROR]: [failure: VoiceSessionFailure];
  [IPC_VOICE_REPORT_SESSION_ERROR_STATE]: [message: string];
  [IPC_DICTATION_CANCEL_OPENROUTER]: [payload: { requestId: string }];
  [IPC_DICTATION_ACTIVE_CHANGED]: [payload: { active: boolean }];
  [IPC_DICTATION_ON_DEVICE_AUDIO]: [
    payload: { sessionId: string; pcm: ArrayBuffer },
  ];
  [IPC_DICTATION_ON_DEVICE_CANCEL]: [payload: { sessionId: string }];
  [IPC_DICTATION_CAPTURE_ARM]: [payload: { captureId: string }];
  [IPC_DICTATION_CAPTURE_CLOSE]: [
    payload: { captureId: string; discard?: boolean },
  ];
  [IPC_SHOW_STELLA_FRAME]: [
    payload: { captureId: string; t: number; jpeg: ArrayBuffer },
  ];
  [IPC_SHOW_STELLA_VIDEO_CHUNK]: [
    payload: { captureId: string; chunk: ArrayBuffer; mimeType: string },
  ];
  [IPC_SHOW_STELLA_RECORDER_STARTED]: [
    payload: { captureId: string; atMs: number },
  ];
  [IPC_SHOW_STELLA_RECORDER_FAILED]: [
    payload: { captureId: string; message: string },
  ];
  [IPC_SHOW_STELLA_DONE]: [];
  [IPC_SHOW_STELLA_REVIEW_FOCUSABLE]: [payload: { focusable: boolean }];
  [IPC_SHOW_STELLA_OVERLAY_INFO]: [payload: ShowStellaOverlayInfo];
  [IPC_DICTATION_OPEN_SYSTEM_DICTATION_SETTINGS]: [];
  [IPC_DICTATION_PLAY_SOUND]: [
    payload: { sound: "startRecording" | "stopRecording" | "cancel" },
  ];
  [IPC_APP_SET_UNREAD_BADGE]: [badge: UnreadBadge];
  [IPC_VIEWER_WINDOW_MOVE]: [move: ViewerWindowMove];
  [IPC_VIEWER_WINDOW_ACT]: [act: ViewerWindowAct];
  [IPC_COMPANION_HELLO]: [];
  [IPC_COMPANION_HOVER]: [hovered: boolean];
  [IPC_COMPANION_PANEL_STATUS]: [status: CompanionPanelStatus];
  [IPC_COMPANION_TOGGLE_EXPANDED]: [];
  [IPC_COMPANION_DRAG_START]: [cursor: CompanionDragMove];
  [IPC_COMPANION_DRAG_MOVE]: [cursor: CompanionDragMove];
  [IPC_COMPANION_DRAG_END]: [];
  [IPC_COMPANION_FOCUS]: [];
  [IPC_COMPANION_OPEN_MAIN]: [];
  [IPC_COMPANION_SHOW_CONTEXT_MENU]: [];
  [IPC_COMPANION_SEND]: [payload: CompanionSendRequest];
  [IPC_COMPANION_PUBLISH_STATE]: [state: CompanionState];
  [IPC_SHELL_OPEN_EXTERNAL]: [url: string];
  [IPC_SHELL_SHOW_IN_FOLDER]: [filePath: string];
  [IPC_CONTEXT_MENU_ITEMS]: [reply: ContextMenuCollectReply];
  [IPC_DIAGNOSTICS_REPORT_ERROR]: [
    payload: {
      message?: string;
      stack?: string;
      source?: string;
      kind?: string;
    },
  ];
  [IPC_DIAGNOSTICS_REPORT_TIMING]: [
    payload: {
      phase: string;
      elapsedMs: number;
      durationMs?: number;
      outcome?: "hit" | "miss" | "success" | "unavailable";
    },
  ];
};

export type IpcEventContract = {
  [IPC_BACKEND_LIVE_EVENT]: BackendLiveEvent;
  [IPC_MEMORY_SYNC_STATUS]: MemorySyncStatus;
  [IPC_DISPLAY_UPDATE]: unknown;
  [IPC_DISPLAY_OPEN_SHARE_LINK]: { url: string };
  [IPC_OFFICE_PREVIEW_UPDATE]: OfficePreviewSnapshot;
  [IPC_UI_STATE]: UiState;
  [IPC_EXECUTION_REMOTE_REQUEST]: {
    requestedAt: number;
    requesterLabel?: string;
  };
  [IPC_EXECUTION_TARGET_SET]: { target: ExecutionTarget };
  [IPC_APP_SOURCE_STATE]: AppSourceState;
  [IPC_SELF_HOST_PAIR_LINK]: { link: string };
  [IPC_CHAT_CONTEXT_UPDATED]: ChatContextUpdate | null;
  [IPC_CAPTURE_REGION_FAILED]: void;
  [IPC_OVERLAY_START_REGION_CAPTURE]: { mode?: "capture" | "window-attach" };
  [IPC_OVERLAY_END_REGION_CAPTURE]: void;
  [IPC_SHOW_STELLA_RECORDED]: ShowStellaRecorded;
  [IPC_SHOW_STELLA_SEND]: ShowStellaSendRequest;
  [IPC_SHOW_STELLA_OVERLAY_STATE]: ShowStellaOverlayState;
  [IPC_SHOW_STELLA_INK]: ShowStellaInk;
  [IPC_SHOW_STELLA_STOP_RECORDER]: { captureId: string };
  [IPC_OVERLAY_WINDOW_HIGHLIGHT]:
    | (IpcRect & { tone?: WindowHighlightTone })
    | null;
  [IPC_UI_STATE_KV_CHANGED]: Record<string, string | null>;
  [IPC_VOICE_ORCHESTRATOR_ACTIVITY]: VoiceOrchestratorActivity;
  [IPC_VOICE_RUNTIME_STATE]: VoiceRuntimeSnapshot;
  [IPC_VOICE_SESSION_ERROR]: VoiceSessionFailure;
  [IPC_VOICE_SESSION_ERROR_STATE]: string;
  [IPC_VOICE_PREFERENCES_CHANGED]: RealtimeVoicePreferences;
  [IPC_DICTATION_TOGGLE]: DictationToggle;
  [IPC_DICTATION_CAPTURE_AUDIO]: { captureId: string; pcm: ArrayBuffer };
  [IPC_DICTATION_CAPTURE_EVENT]: DictationCaptureEvent;
  [IPC_VIEWER_WINDOW_CLOSED]: ViewerWindowClosed;
  [IPC_COMPANION_LAYOUT]: CompanionLayout;
  [IPC_COMPANION_ACTIVITY]: CompanionActivity;
  [IPC_COMPANION_SET_EXPANDED]: { expanded: boolean };
  [IPC_COMPANION_STATE]: CompanionState;
  [IPC_COMPANION_SEND_REQUESTED]: CompanionSendRequest;
  [IPC_COMPANION_VISIBLE_CHANGED]: CompanionVisibility;
  [IPC_PI_CHAT_EVENTS]: PiChatEventsPayload;
  [IPC_RUNTIME_AVAILABILITY]: RuntimeAvailabilitySnapshot;
  [IPC_AUTH_SESSION_INVALIDATED]: void;
  [IPC_PREFERENCES_READ_ALOUD_CHANGED]: boolean;
  [IPC_PREFERENCES_WAKE_WORD_CHANGED]: boolean;
  [IPC_PREFERENCES_MODELS_UPDATED]: RuntimeModelCatalogSnapshot;
  [IPC_PREFERENCES_LOCAL_MODELS_CHANGED]: void;
  [IPC_CLAUDE_ACCOUNTS_CHANGED]: void;
  [IPC_ANTIGRAVITY_SIGN_IN_PROGRESS]: AntigravitySignInProgress;
  [IPC_CLAUDE_ACCOUNTS_INSTALL_PROGRESS]: ClaudeCliInstallProgress;
  [IPC_CHATGPT_PROFILES_CHANGED]: void;
  [IPC_USER_ASK_OPENED]: UserAsk;
  [IPC_USER_ASK_UPDATED]: UserAsk;
  [IPC_USER_ASK_SECURE_VALUES_SYNC_CHANGED]: SavedValuesSyncStatus;
  [IPC_USER_ASK_CLOSED]: { askId: string; state: UserAskState };
  [IPC_CONNECTOR_CONNECT_REQUEST]: ConnectorConnectRequest;
  [IPC_CONNECTOR_CONNECT_UPDATE]: ConnectorConnectUpdate;
  [IPC_BROWSER_BRIDGE_STATUS]: StellaBrowserBridgeStatus;
  [IPC_BROWSER_VIEW_STATE]: BrowserViewState;
  [IPC_BROWSER_EXTENSION_CLIENTS_CHANGED]: BrowserExtensionClientsState;
  [IPC_SCHEDULE_UPDATED]: void;
  [IPC_DISPLAY_CANVAS_HTML_CHANGED]: void;
  [IPC_LOCAL_CHAT_UPDATED]: LocalChatUpdatedPayload | null;
  [IPC_CONTEXT_MENU_COLLECT]: ContextMenuCollectRequest;
  [IPC_CONTEXT_MENU_SELECT]: ContextMenuSelection;
};

export type IpcInvokeChannel = keyof IpcInvokeContract;
export type IpcInvokeArgs<C extends IpcInvokeChannel> =
  IpcInvokeContract[C]["req"];
export type IpcInvokeResult<C extends IpcInvokeChannel> =
  IpcInvokeContract[C]["res"];

export type IpcSendChannel = keyof IpcSendContract;
export type IpcSendArgs<C extends IpcSendChannel> = IpcSendContract[C];

export type IpcSyncChannel = keyof IpcSyncContract;
export type IpcSyncArgs<C extends IpcSyncChannel> = IpcSyncContract[C]["req"];
export type IpcSyncResult<C extends IpcSyncChannel> = IpcSyncContract[C]["res"];

export type IpcEventChannel = keyof IpcEventContract;
export type IpcEventPayload<C extends IpcEventChannel> = IpcEventContract[C];

export type TypedIpcRenderer = {
  invoke: <C extends IpcInvokeChannel>(
    channel: C,
    ...args: IpcInvokeArgs<C>
  ) => Promise<IpcInvokeResult<C>>;
  send: <C extends IpcSendChannel>(channel: C, ...args: IpcSendArgs<C>) => void;
  sendSync: <C extends IpcSyncChannel>(
    channel: C,
    ...args: IpcSyncArgs<C>
  ) => IpcSyncResult<C>;
  on: <C extends IpcEventChannel>(
    channel: C,
    listener: (event: unknown, payload: IpcEventPayload<C>) => void,
  ) => () => void;
};
