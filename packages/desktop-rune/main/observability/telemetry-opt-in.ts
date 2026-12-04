import { loadLocalPreferences, updateLocalPreferences } from "@stella/node-shared/preferences/local-preferences";

/**
 * Where optional telemetry needs a yes first (opt-in): the EU and EEA, the UK, South Korea, China and Québec.
 * Elsewhere the privacy policy and the switches in Settings › Privacy are enough. Read from this computer only
 * (its time zone and locale, no network): a computer set to one of these places is asked.
 */
const OPT_IN_COUNTRIES = new Set([
  // EU
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT",
  "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  // EEA, UK and its crown dependencies, Korea, China
  "IS", "LI", "NO", "GB", "GG", "JE", "IM", "GI", "KR", "CN",
]);

const OPT_IN_TIME_ZONES = new Set([
  "Europe/Amsterdam", "Europe/Athens", "Europe/Berlin", "Europe/Bratislava", "Europe/Brussels", "Europe/Bucharest",
  "Europe/Budapest", "Europe/Busingen", "Europe/Copenhagen", "Europe/Dublin", "Europe/Helsinki", "Europe/Lisbon",
  "Europe/Ljubljana", "Europe/Luxembourg", "Europe/Madrid", "Europe/Malta", "Europe/Mariehamn", "Europe/Nicosia",
  "Europe/Oslo", "Europe/Paris", "Europe/Prague", "Europe/Riga", "Europe/Rome", "Europe/Sofia", "Europe/Stockholm",
  "Europe/Tallinn", "Europe/Vaduz", "Europe/Vienna", "Europe/Vilnius", "Europe/Warsaw", "Europe/Zagreb",
  "Europe/London", "Europe/Belfast", "Europe/Guernsey", "Europe/Isle_of_Man", "Europe/Jersey", "Europe/Gibraltar",
  "Asia/Nicosia", "Asia/Famagusta", "Atlantic/Azores", "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Reykjavik",
  "Africa/Ceuta", "Arctic/Longyearbyen", "America/Cayenne", "America/Guadeloupe", "America/Martinique",
  "America/Marigot", "Indian/Reunion", "Indian/Mayotte",
  "Eire", "GB", "GB-Eire", "Iceland", "Poland", "Portugal", "CET", "EET", "MET", "WET",
  "Asia/Seoul", "ROK",
  "Asia/Shanghai", "Asia/Chongqing", "Asia/Chungking", "Asia/Harbin", "Asia/Urumqi", "Asia/Kashgar", "PRC",
  "America/Montreal",
]);

/** Eastern Canada time zones shared by Québec and its neighbours: Québec when the computer is set to French. */
const QUEBEC_SHARED_TIME_ZONES = new Set(["America/Toronto", "America/Blanc-Sablon", "America/Nipigon", "America/Thunder_Bay"]);

const systemLocale = (): string => {
  const env = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
  const fromEnv = env.split(".")[0]?.replace("_", "-");
  if (fromEnv && fromEnv !== "C" && fromEnv !== "POSIX") return fromEnv;
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return "";
  }
};

export const telemetryOptInRequiredHere = (): boolean => {
  let timeZone = "";
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {}
  if (OPT_IN_TIME_ZONES.has(timeZone)) return true;
  const locale = systemLocale();
  let region = "";
  let language = "";
  try {
    const parsed = new Intl.Locale(locale);
    region = parsed.region?.toUpperCase() ?? "";
    language = parsed.language;
  } catch {}
  if (OPT_IN_COUNTRIES.has(region)) return true;
  return language === "fr" && (region === "CA" || QUEBEC_SHARED_TIME_ZONES.has(timeZone));
};

/**
 * On a computer in an opt-in place, optional telemetry waits for a yes ("pending": both switches read off) until
 * the user answers the question Stella asks once telemetry could go (signed in, or using Stella's model). Not
 * asked when both switches are already off, and asked once: an answer stays.
 */
export const noteTelemetryOptIn = (stellaDataDir: string): void => {
  try {
    const prefs = loadLocalPreferences(stellaDataDir);
    if (prefs.telemetryOptIn !== null) return;
    if (!prefs.telemetryEnabled && prefs.anonymousCountsEnabled === false) return;
    if (!telemetryOptInRequiredHere()) return;
    updateLocalPreferences(stellaDataDir, (current) => (current.telemetryOptIn === null ? { telemetryOptIn: "pending" } : null));
  } catch {
    // Unreadable preferences: the switches read off until they can be read anyway.
  }
};