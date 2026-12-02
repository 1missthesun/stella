// Anonymous counts of what visitors do to get Stella: installer clicks (/download/<platform>) and the
// phone choices (app store links, sending the link to a computer). One Analytics Engine data point
// per event, no identifiers: the stella.sh page it happened on, the device class and the country.
//
// Dataset schema (SITE_EVENTS): index1 = event; blob1 = event, blob2 = detail (platform, store or
// action), blob3 = page path on stella.sh ("" when unknown), blob4 = device (desktop | phone |
// tablet | bot), blob5 = guide (`niche/slug` from ?from=, else ""), blob6 = country,
// blob7 = os (windows | mac | linux | android | ios | chromeos | other); double1 = 1.

const PHONE_EVENTS = new Set(["app-store", "play-store", "send-link", "copy-link", "clip-play"]);
const DOWNLOAD = /^\/download\/([a-z0-9-]{1,32})\/?$/;
const GUIDE = /^[a-z0-9-]{1,40}\/[a-z0-9-]{1,100}$/;
const BOT = /bot|crawl|spider|slurp|curl|wget|python|go-http|headless|axios|okhttp|powershell|winhttp|libwww|java\/|node-fetch|undici|preview/i;

const deviceOf = (request) => {
  const ua = request.headers.get("User-Agent") ?? "";
  if (!ua || BOT.test(ua) || request.cf?.verifiedBotCategory) return "bot";
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return "tablet";
  if (/iPhone|iPod|Android|Mobile/i.test(ua)) return "phone";
  return "desktop";
};

const osOf = (request) => {
  const ua = request.headers.get("User-Agent") ?? "";
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/CrOS/i.test(ua)) return "chromeos";
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac OS X|Macintosh/i.test(ua)) return "mac";
  if (/Linux|X11/i.test(ua)) return "linux";
  return "other";
};

/** The stella.sh page path from a same-origin URL (Referer, or the page a beacon names). */
const sitePath = (value, origin) => {
  try {
    const url = new URL(value ?? "", origin);
    if (url.origin !== origin) return "";
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return /^[\w./-]{1,160}$/.test(path) ? path : "";
  } catch {
    return "";
  }
};

const write = (env, request, event, detail, page, guide) => {
  try {
    env?.SITE_EVENTS?.writeDataPoint({
      indexes: [event],
      blobs: [event, detail, page, deviceOf(request), guide, String(request.cf?.country ?? ""), osOf(request)],
      doubles: [1],
    });
  } catch {
  }
};

/** Records an installer click once the site has answered /download/<platform> with a redirect. */
export const recordDownload = (request, env, response) => {
  if (request.method !== "GET" || response.status !== 302) return;
  const url = new URL(request.url);
  const match = DOWNLOAD.exec(url.pathname);
  if (!match) return;
  const guide = url.searchParams.get("from")?.trim().toLowerCase() ?? "";
  write(env, request, "installer", match[1], sitePath(request.headers.get("Referer"), url.origin), GUIDE.test(guide) ? guide : "");
};

/** POST /api/site-event {event, page, guide}: a phone visitor's choice, sent with sendBeacon. */
export const siteEventResponse = async (request, env) => {
  const url = new URL(request.url);
  if (request.method === "POST") {
    try {
      const body = JSON.parse((await request.text()).slice(0, 1000));
      const [event, detail = ""] = String(body?.event ?? "").split(":");
      const guide = String(body?.guide ?? "");
      if (PHONE_EVENTS.has(event)) {
        write(env, request, event, /^[a-z0-9-]{0,40}$/.test(detail) ? detail : "", sitePath(body?.page, url.origin), GUIDE.test(guide) ? guide : "");
      }
    } catch {
    }
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
};
