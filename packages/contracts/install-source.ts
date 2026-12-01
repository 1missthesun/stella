// The stella.sh guide an install came from. The /how pages link Download to
// /download/<platform>?from=<niche>/<slug>, the site forwards `from` onto the
// launcher's download URL, and the browser records that URL on the file it
// saved (Windows Mark-of-the-Web, the macOS quarantine event, Linux
// `user.xdg.origin.url`). At first run the app reads it back from there, so
// nothing about the person travels: only which guide they were reading.

export const INSTALL_GUIDE_PATTERN = /^[a-z0-9-]{1,40}\/[a-z0-9-]{1,100}$/;

export const INSTALL_SOURCE_PLANS = ["claude", "chatgpt", "gemini"] as const;
export type InstallSourcePlan = (typeof INSTALL_SOURCE_PLANS)[number];

export const isInstallGuideId = (value: unknown): value is string =>
  typeof value === "string" && INSTALL_GUIDE_PATTERN.test(value);

const STELLA_HOSTS = new Set(["stella.sh", "www.stella.sh", "dl.stella.sh"]);

const guideFromPath = (pathname: string): string | null => {
  const match = /^\/how\/([a-z0-9-]{1,40})\/([a-z0-9-]{1,100})\/?$/.exec(pathname);
  return match ? `${match[1]}/${match[2]}` : null;
};

/**
 * The guide named by a URL the browser recorded on the download: the
 * download URL's `from` (on stella.sh or dl.stella.sh), or a referrer that is
 * itself a /how guide page. Anything else is no guide.
 */
export const installGuideFromUrl = (raw: string | null | undefined): string | null => {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!STELLA_HOSTS.has(url.hostname)) return null;
  const from = url.searchParams.get("from")?.trim().toLowerCase();
  if (isInstallGuideId(from)) return from;
  return guideFromPath(url.pathname);
};

/** What the welcome needs to know about the guide, from stella.sh's /how/<guide>/start.json. */
export type InstallGuide = {
  id: string;
  /** The guide's short task title, e.g. "Install GTA 6 mods". */
  title: string;
  /** What the person would ask Stella, in their words. */
  prompt: string;
  /** The guide's jobs go best on a top model. */
  needsTopModel: boolean;
  /** The plan the guide recommends, when it names one. */
  recommended?: InstallSourcePlan;
};

const TEXT_MAX = 600;

const cleanText = (value: unknown, max = TEXT_MAX): string | null =>
  typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;

export const parseInstallGuide = (value: unknown): InstallGuide | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id : null;
  const title = cleanText(raw.title, 160);
  const prompt = cleanText(raw.prompt);
  if (!isInstallGuideId(id) || !title || !prompt) return null;
  const recommended = (INSTALL_SOURCE_PLANS as readonly unknown[]).includes(raw.recommended)
    ? (raw.recommended as InstallSourcePlan)
    : undefined;
  return {
    id,
    title,
    prompt,
    needsTopModel: raw.needsTopModel === true,
    ...(recommended ? { recommended } : {}),
  };
};

export const installGuideUrl = (id: string, origin = "https://stella.sh"): string =>
  `${origin.replace(/\/+$/, "")}/how/${id}/start.json`;
