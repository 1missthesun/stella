import { execFile } from "node:child_process";
import {
  app,
  nativeImage,
  type BrowserWindow,
} from "../../host/platform/index.ts";
import {
  DEFAULT_MESSAGE_SOUND,
  normalizeMessageSound,
  type MessageSoundPreferences,
  type UnreadBadge,
} from "@stella/contracts/message-sound";
import {
  getMessageSoundPreferences,
  updateLocalPreferences,
} from "@stella/node-shared/preferences/local-preferences";
import { notify } from "./define.js";

export type ChatAlertApiOptions = {
  getStellaDataDir: () => string | null;
  getFullWindow: () => BrowserWindow | null;
};

const MAX_BADGE_COUNT = 999;
const QUIET_PROBE_TIMEOUT_MS = 1_000;

const probe = (command: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: QUIET_PROBE_TIMEOUT_MS }, (error, stdout) => {
      resolve(error ? null : String(stdout));
    });
  });

const linuxIsQuiet = async (): Promise<boolean> => {
  const [makoMode, gnomeBanners] = await Promise.all([
    probe("makoctl", ["mode"]),
    probe("gsettings", ["get", "org.gnome.desktop.notifications", "show-banners"]),
  ]);
  if (makoMode && /do-not-disturb|dnd/i.test(makoMode)) return true;
  return gnomeBanners?.trim() === "false";
};

const isSystemQuiet = async (): Promise<boolean> =>
  process.platform === "linux" ? await linuxIsQuiet() : false;

const badgeLabel = (count: number) =>
  count > 99 ? "99+" : String(count);

const applyUnreadBadge = (badge: UnreadBadge, window: BrowserWindow | null) => {
  const count = Math.max(0, Math.min(MAX_BADGE_COUNT, Math.floor(Number(badge.count) || 0)));
  if (process.platform === "darwin") {
    app.dock?.setBadge(count > 0 ? badgeLabel(count) : "");
    return;
  }
  if (process.platform === "win32") {
    if (!window || window.isDestroyed()) return;
    const overlay =
      count > 0 && badge.overlayIconDataUrl?.startsWith("data:image/png;base64,")
        ? nativeImage.createFromDataURL(badge.overlayIconDataUrl)
        : null;
    window.setOverlayIcon(
      overlay && !overlay.isEmpty() ? overlay : null,
      count > 0 ? `${count} unread from Stella` : "",
    );
    return;
  }
  app.setBadgeCount(count);
};

export const createChatAlertApi = (options: ChatAlertApiOptions) => {
  const readPreferences = (): MessageSoundPreferences => {
    const dataDir = options.getStellaDataDir();
    return dataDir
      ? getMessageSoundPreferences(dataDir)
      : { enabled: true, sound: DEFAULT_MESSAGE_SOUND };
  };

  return {
    system: {
      getMessageSound: () => readPreferences(),
      setMessageSound: (patch: Partial<MessageSoundPreferences>) => {
        const current = readPreferences();
        const next: MessageSoundPreferences = {
          enabled: typeof patch?.enabled === "boolean" ? patch.enabled : current.enabled,
          sound: patch?.sound === undefined ? current.sound : normalizeMessageSound(patch.sound),
        };
        const dataDir = options.getStellaDataDir();
        if (dataDir) {
          updateLocalPreferences(dataDir, {
            messageSoundEnabled: next.enabled,
            ...(patch?.sound === undefined ? {} : { messageSoundChoice: next.sound }),
          });
        }
        return next;
      },
      isQuiet: () => isSystemQuiet(),
      setUnreadBadge: notify((badge: UnreadBadge) => {
        applyUnreadBadge(badge, options.getFullWindow());
      }),
    },
  };
};
