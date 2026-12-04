export type StellaHostKind = "desktop" | "website" | "browser-dev";

const websiteBuild = import.meta.env.VITE_STELLA_WEB_BUILD === "1";

export const stellaHostKind = (): StellaHostKind => {
  if (websiteBuild) return "website";
  if (typeof window !== "undefined" && window.desktop) return "desktop";
  return "browser-dev";
};

export const isWebsiteHost = (): boolean => stellaHostKind() === "website";

const browserCanSelectSpeaker = (): boolean =>
  typeof HTMLMediaElement !== "undefined" &&
  "setSinkId" in HTMLMediaElement.prototype;

export const platformCapabilities = Object.freeze({
  website: websiteBuild,
  onboarding: !websiteBuild,
  nativeBridges: !websiteBuild,
  phoneAccess: !websiteBuild,
  shortcuts: !websiteBuild,
  nativeSettings: !websiteBuild,
  localFiles: !websiteBuild,
  localModels: !websiteBuild,
  realtimeVoice: !websiteBuild,
  /** The website build has no media page, so it can't open the microphone. */
  dictation: !websiteBuild,
  browserUploads: websiteBuild,
  automaticExecutionLabel: websiteBuild ? "Automatic" : "This computer",
  canSelectSpeaker: browserCanSelectSpeaker,
});
