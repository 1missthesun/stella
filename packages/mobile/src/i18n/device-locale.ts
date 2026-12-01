import { I18nManager, NativeModules, Platform, Settings } from "react-native";

const fromIntl = (): string[] => {
  try {
    if (typeof Intl === "undefined") return [];
    const resolved = new Intl.DateTimeFormat().resolvedOptions().locale;
    return typeof resolved === "string" && resolved ? [resolved] : [];
  } catch {
    return [];
  }
};

/**
 * The languages the user put in order in iOS Settings, then the region's locale. `Settings` reads them
 * through the TurboModule; the old bridge's `NativeModules.SettingsManager` is empty under the New
 * Architecture, which left only `Intl`, and that follows the region (German with a US region read English).
 */
const fromIos = (): string[] => {
  if (Platform.OS !== "ios") return [];
  const read = (key: string): unknown => {
    try {
      const value = Settings.get(key);
      if (value !== undefined) return value;
    } catch {
      // No settings module in this build: try the old bridge below.
    }
    try {
      return (NativeModules as { SettingsManager?: { settings?: Record<string, unknown> } }).SettingsManager?.settings?.[key];
    } catch {
      return undefined;
    }
  };
  const list: string[] = [];
  const languages = read("AppleLanguages");
  if (Array.isArray(languages)) {
    for (const tag of languages) if (typeof tag === "string" && tag) list.push(tag);
  }
  const locale = read("AppleLocale");
  if (typeof locale === "string" && locale) list.push(locale.replace(/_/g, "-"));
  return list;
};

const fromAndroid = (): string[] => {
  if (Platform.OS !== "android") return [];
  try {
    const identifier = I18nManager.getConstants?.().localeIdentifier;
    return typeof identifier === "string" && identifier ? [identifier] : [];
  } catch {
    return [];
  }
};

export const deviceLanguageTags = (): string[] => [
  ...fromIos(),
  ...fromAndroid(),
  ...fromIntl(),
];
