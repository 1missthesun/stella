#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ACCOUNT_ID = "f34b91c9c7dc22f0aef0ba855a9f026f";
const RUM_SITE_TAG = "0b9ef09028c9477aa51197a9e9279a79";
const TOKEN_FILE = path.join(os.homedir(), ".config", "stella-dev", "cloudflare-analytics-token");
const DAY_MS = 24 * 60 * 60_000;

const args = process.argv.slice(2);
const dev = args.includes("--dev");
const asJson = args.includes("--json");
const daysArg = args.indexOf("--days");
const days = daysArg >= 0 ? Math.max(1, Math.min(60, Number(args[daysArg + 1]) || 7)) : 7;
const COUNTS = dev ? "stella_anonymous_counts_dev" : "stella_anonymous_counts";
const SHORT_LINKS = dev ? "stella_short_links_dev" : "stella_short_links";
// Analytics Engine can't delete rows; production rows before this time are launch tests.
const SHORT_LINKS_SINCE = dev ? "1970-01-01 00:00:00" : "2026-11-10 08:00:00";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const readTokenFile = () => {
  try {
    return readFileSync(TOKEN_FILE, "utf8").trim() || null;
  } catch {
    return null;
  }
};

const wranglerToken = () => {
  const candidates = [
    path.join(repoRoot, "workers/telemetry/node_modules/.bin/wrangler"),
    path.join(repoRoot, "node_modules/.bin/wrangler"),
  ].filter((file) => existsSync(file));
  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, ["auth", "token", "--json"], {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 60_000,
      }).toString();
      const token = JSON.parse(out).token;
      if (typeof token === "string" && token) return token;
    } catch {
    }
  }
  return null;
};

// Cloudflare: wrangler's login cannot read Web Analytics; that needs a token with "Account Analytics: Read".
const analyticsToken = process.env.CLOUDFLARE_ANALYTICS_TOKEN?.trim() || readTokenFile();
const engineToken = process.env.CLOUDFLARE_API_TOKEN?.trim() || analyticsToken || wranglerToken();

const sql = async (query) => {
  if (!engineToken) throw new Error("no Cloudflare credential for Analytics Engine");
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/analytics_engine/sql`,
    { method: "POST", headers: { authorization: `Bearer ${engineToken}` }, body: query },
  );
  const text = await response.text();
  if (!response.ok) throw new Error(`Analytics Engine ${response.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text).data ?? [];
};

// Analytics Engine: a dataset that has never been written does not exist yet.
const sqlOrEmpty = async (query) => {
  try {
    return { rows: await sql(query), error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/unknown table|does not exist|UNKNOWN_TABLE/i.test(message)) return { rows: [], error: null };
    return { rows: [], error: message };
  }
};

const tally = (values) => {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]));
};

// Every published launcher keeps its files under launcher/releases/<run number>/
// (build-launchers.yml), so one that isn't there was only ever a test build.
// Launchers before 94 predate dl.stella.sh and only some were copied there, so
// they count as published. A lookup that fails leaves the version counted
// (undefined, not false).
const FIRST_LAUNCHER_ON_DL = 94;
const RELEASES_URL = "https://dl.stella.sh/launcher/releases";
const publishedLauncherVersions = async (versions) => {
  const unique = [...new Set(versions.filter((version) => Number.isFinite(version) && version >= FIRST_LAUNCHER_ON_DL))];
  const entries = await Promise.all(
    unique.map(async (version) => {
      try {
        const response = await fetch(`${RELEASES_URL}/${version}/VERSION`, { method: "HEAD" });
        if (response.status === 404) return [version, false];
        return [version, response.ok ? true : undefined];
      } catch {
        return [version, undefined];
      }
    }),
  );
  return new Map(entries);
};

const now = Date.now();
const windowStart = now - days * DAY_MS;

const installCounts = async () => {
  const { rows, error } = await sqlOrEmpty(
    `SELECT index1 AS install, blob1 AS type, blob2 AS detail, blob3 AS platform, blob4 AS release, blob7 AS engine, double1 AS at, _sample_interval AS weight
     FROM ${COUNTS}
     WHERE timestamp > NOW() - INTERVAL '${Math.max(days * 2, 14) + 1}' DAY
     LIMIT 100000 FORMAT JSON`,
  );
  if (error) return { error };
  const byInstall = new Map();
  for (const row of rows) {
    const entry = byInstall.get(row.install) ?? { events: [] };
    entry.events.push({ type: row.type, detail: row.detail, platform: row.platform, release: row.release, engine: row.engine, at: Number(row.at) });
    byInstall.set(row.install, entry);
  }
  // Our own test installs that reached production before desktops sent them to
  // the dev dataset (anonymous-counts.ts countsEnvironment), so they don't
  // count as installs: a launcher build that was never published (release
  // `.l0`, `.l128` from a branch run, `.l199` built by hand: no
  // launcher/releases/<n>/ on dl.stella.sh), or a release with no published
  // Stella (`+s<commit>`) whose first run is one of 3+ on the same platform and
  // release within 20 minutes (agents' first-install runs; launcher CI before
  // 87a83e861). On 2026-11-27 they were 30 of 81 "new installs", and none replied.
  const newRuns = [...byInstall].flatMap(([install, { events }]) =>
    events
      .filter((event) => event.type === "first_run" && event.detail === "new")
      .slice(0, 1)
      .map((event) => ({ install, ...event })),
  );
  const launcherOf = (release) => Number(/[+.]l(\d+)$/.exec(release ?? "")?.[1] ?? NaN);
  const publishedLaunchers = await publishedLauncherVersions(newRuns.map((run) => launcherOf(run.release)));
  const testInstalls = new Set(
    newRuns
      .filter((run) => {
        const launcher = launcherOf(run.release);
        if (launcher < 10 || launcher >= 900000) return true;
        if (Number.isFinite(launcher) && publishedLaunchers.get(launcher) === false) return true;
        if (/\+s[0-9a-f]{12}/.test(run.release ?? "")) return false;
        const peers = newRuns.filter(
          (other) =>
            other.platform === run.platform &&
            other.release === run.release &&
            Math.abs(other.at - run.at) <= 20 * 60_000,
        );
        return peers.length >= 3;
      })
      .map((run) => run.install),
  );
  const testInstallsInWindow = newRuns.filter((run) => testInstalls.has(run.install) && run.at >= windowStart).length;
  for (const install of testInstalls) byInstall.delete(install);
  const firstOf = (events, type) =>
    events.filter((event) => event.type === type).sort((a, b) => a.at - b.at)[0] ?? null;

  const newInstalls = [];
  const startedCounting = [];
  const engineChosen = [];
  const firstReplies = [];
  const foundVia = [];
  const activeInWindow = new Set();
  const cohort = { size: 0, returned: 0 };
  const replyCohort = { size: 0, replied: 0 };
  const SETUP_ORDER = ["signin", "extras", "chat"];
  const lastSetupStep = [];
  const day1Messages = [];
  const turnErrors = [];
  const turnErrorEngines = [];
  const turnErrorCauses = [];
  const appEngines = [];
  for (const [install, { events }] of byInstall) {
    const firstRun = firstOf(events, "first_run");
    if (firstRun && firstRun.at >= windowStart) {
      (firstRun.detail === "new" ? newInstalls : startedCounting).push(firstRun.platform);
    }
    const chosen = firstOf(events, "engine_chosen");
    if (chosen && chosen.at >= windowStart) engineChosen.push(chosen.detail);
    const reply = firstOf(events, "first_reply");
    if (reply && reply.at >= windowStart) firstReplies.push(reply.detail);
    const answer = firstOf(events, "found_via");
    if (answer && answer.at >= windowStart) foundVia.push(answer.detail);
    if (events.some((event) => event.type === "active_day" && event.at >= windowStart)) activeInWindow.add(install);
    // The app engine of the install's latest active day ("rune", "electron:x11", ...);
    // releases before the field leave it empty.
    const lastActive = events
      .filter((event) => event.type === "active_day" && event.at >= windowStart)
      .reduce((latest, event) => (latest && latest.at > event.at ? latest : event), null);
    if (lastActive) appEngines.push(lastActive.engine || "(not reported)");
    if (firstRun?.detail === "new" && firstRun.at >= windowStart && firstRun.at <= now - DAY_MS) {
      replyCohort.size += 1;
      if (events.some((event) => event.type === "first_reply" && event.at <= firstRun.at + DAY_MS)) replyCohort.replied += 1;
    }
    if (firstRun?.detail === "new" && firstRun.at >= windowStart) {
      const reached = events
        .filter((event) => event.type === "setup_step")
        .map((event) => SETUP_ORDER.indexOf(event.detail))
        .filter((index) => index >= 0);
      lastSetupStep.push(reached.length ? SETUP_ORDER[Math.max(...reached)] : "(none)");
      const sent = events
        .filter((event) => event.type === "day1_message")
        .map((event) => Number(event.detail))
        .filter(Number.isFinite);
      const n = sent.length ? Math.max(...sent) : 0;
      day1Messages.push(n === 0 ? "0" : n === 1 ? "1" : n <= 3 ? "2-3" : n <= 9 ? "4-9" : "10+");
    }
    for (const event of events) {
      if (event.type === "turn_error_cause" && event.at >= windowStart) {
        turnErrorCauses.push(`${event.engine || "(unknown)"} ${event.detail}`);
        continue;
      }
      if (event.type !== "turn_error" || event.at < windowStart) continue;
      turnErrors.push(event.detail);
      turnErrorEngines.push(event.engine || "(unknown)");
    }
    if (firstRun?.detail === "new" && firstRun.at <= now - 8 * DAY_MS && firstRun.at > now - 15 * DAY_MS) {
      cohort.size += 1;
      const activeDays = events.filter(
        (event) => event.type === "active_day" && event.at >= firstRun.at - 60_000 && event.at <= firstRun.at + 7 * DAY_MS,
      ).length;
      if (activeDays >= 2) cohort.returned += 1;
    }
  }
  return {
    installs: {
      new: newInstalls.length,
      byPlatform: tally(newInstalls),
      existingStartedCounting: startedCounting.length,
      testInstallsLeftOut: testInstallsInWindow,
    },
    activeInstalls: activeInWindow.size,
    activeByAppEngine: tally(appEngines),
    engineChosen: tally(engineChosen),
    firstReplies: { total: firstReplies.length, byEngine: tally(firstReplies) },
    activation: newInstalls.length
      ? `${firstReplies.length} first replies / ${newInstalls.length} new installs`
      : "no new installs",
    // Per install: new installs at least a day old that got a first reply within 24 h.
    firstReplyWithin24h: replyCohort.size
      ? `${replyCohort.replied}/${replyCohort.size} (${Math.round((100 * replyCohort.replied) / replyCohort.size)}%)`
      : "no new installs a day old yet",
    sevenDayReturn: cohort.size
      ? { cohort: cohort.size, returned: cohort.returned, rate: `${Math.round((100 * cohort.returned) / cohort.size)}%` }
      : { cohort: 0, note: "no installs 8-14 days ago yet" },
    foundVia: tally(foundVia),
    setupFunnel: { lastStepReached: tally(lastSetupStep) },
    day1MessagesPerNewInstall: tally(day1Messages),
    turnErrors: {
      total: turnErrors.length,
      byKind: tally(turnErrors),
      byEngine: tally(turnErrorEngines),
      // "<engine> <kind>/<source>:<status>:<code>", from desktops since the cause event shipped.
      byCause: tally(turnErrorCauses),
    },
    // Analytics Engine samples bursts, so one row can stand for several events.
    sampled: rows.some((row) => Number(row.weight) > 1),
  };
};

const shortLinkHits = async () => {
  const { rows, error } = await sqlOrEmpty(
    `SELECT blob1 AS source, blob2 AS country, blob3 AS referrer, SUM(_sample_interval) AS hits
     FROM ${SHORT_LINKS}
     WHERE timestamp > NOW() - INTERVAL '${days}' DAY
       AND timestamp >= toDateTime('${SHORT_LINKS_SINCE}')
     GROUP BY source, country, referrer
     FORMAT JSON`,
  );
  if (error) return { error };
  const sum = (key) => {
    const totals = new Map();
    for (const row of rows) totals.set(row[key] || "(none)", (totals.get(row[key] || "(none)") ?? 0) + Number(row.hits));
    return Object.fromEntries([...totals].sort((a, b) => b[1] - a[1]));
  };
  return { bySource: sum("source"), byCountry: sum("country"), byReferrer: sum("referrer") };
};

const rumReferrers = async () => {
  if (!analyticsToken) {
    return {
      skipped: `needs an API token with Account Analytics: Read in CLOUDFLARE_ANALYTICS_TOKEN or ${TOKEN_FILE}`,
    };
  }
  const query = `query ($account: string!, $filter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!) {
    viewer { accounts(filter: { accountTag: $account }) {
      referrers: rumPageloadEventsAdaptiveGroups(limit: 30, filter: $filter, orderBy: [sum_visits_DESC]) {
        count sum { visits } dimensions { refererHost }
      }
      paths: rumPageloadEventsAdaptiveGroups(limit: 15, filter: $filter, orderBy: [sum_visits_DESC]) {
        count sum { visits } dimensions { requestPath }
      }
    } } }`;
  const variables = {
    account: ACCOUNT_ID,
    filter: {
      siteTag: RUM_SITE_TAG,
      datetime_geq: new Date(windowStart).toISOString(),
      datetime_leq: new Date(now).toISOString(),
      bot: 0,
    },
  };
  const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${analyticsToken}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.errors?.length) {
    return { error: `GraphQL ${response.status}: ${JSON.stringify(body?.errors ?? body).slice(0, 300)}` };
  }
  const account = body?.data?.viewer?.accounts?.[0] ?? {};
  const visits = (group, key) =>
    Object.fromEntries((group ?? []).map((row) => [row.dimensions[key] || "(no referrer)", row.sum.visits]));
  const referrers = visits(account.referrers, "refererHost");
  const total = Object.values(referrers).reduce((a, b) => a + b, 0);
  return {
    visits: total,
    noReferrerShare: total ? `${Math.round((100 * (referrers["(no referrer)"] ?? 0)) / total)}%` : "n/a",
    referrers,
    topPages: visits(account.paths, "requestPath"),
  };
};

const [counts, shortLinks, rum] = await Promise.all([
  installCounts().catch((error) => ({ error: String(error?.message ?? error) })),
  shortLinkHits().catch((error) => ({ error: String(error?.message ?? error) })),
  rumReferrers().catch((error) => ({ error: String(error?.message ?? error) })),
]);

const report = {
  window: `${new Date(windowStart).toISOString().slice(0, 10)} → ${new Date(now).toISOString().slice(0, 10)} (${days} days, ${dev ? "dev" : "production"})`,
  installCounts: counts,
  shortLinkHits: shortLinks,
  webAnalyticsReferrers: rum,
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const show = (title, value) => {
    console.log(`\n${title}`);
    console.log(`${"-".repeat(title.length)}`);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, inner] of Object.entries(value)) {
        const rendered =
          inner && typeof inner === "object"
            ? Object.entries(inner).map(([k, v]) => `${k} ${typeof v === "object" ? JSON.stringify(v) : v}`).join(", ") || "none"
            : String(inner);
        console.log(`  ${key}: ${rendered}`);
      }
    } else {
      console.log(`  ${value}`);
    }
  };
  console.log(`Stella weekly counts — ${report.window}`);
  show("Installs and activation (anonymous counts)", counts);
  show("stella.sh/r/ short-link hits", shortLinks);
  show("stella.sh Web Analytics referrers", rum);
}
