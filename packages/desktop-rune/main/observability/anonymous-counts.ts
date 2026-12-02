import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ANONYMOUS_COUNTS_ENABLED,
  ANONYMOUS_COUNTS_ENDPOINTS,
  ANONYMOUS_COUNTS_MAX_EVENTS,
  ANONYMOUS_COUNTS_SCHEMA_VERSION,
  ANONYMOUS_COUNT_LATER_ENGINES,
  ANONYMOUS_COUNT_LATER_EVENTS,
  ANONYMOUS_COUNT_LATER_TURN_ERROR_KINDS,
  ANONYMOUS_COUNT_PLATFORMS,
  DAY1_MESSAGE_CAP,
  LINUX_DESKTOPS,
  LINUX_SESSION_TYPES,
  TURN_ERRORS_PER_DAY,
  isAnonymousCountsInstallId,
  isInstallSourcePlan,
  isSetupStep,
  isTurnErrorCause,
  isTurnErrorKind,
  anonymousCountOnceKey,
  isAnonymousCountsAck,
  type AnonymousCountEngine,
  type AppEngine,
  type AppEngineReason,
  type AnonymousCountEvent,
  type AnonymousCountItem,
  type AnonymousCountPlatform,
  type AnonymousCountRequest,
  type AnonymousCountsBatch,
  type LinuxDesktop,
  type LinuxSessionType,
} from "@stella/contracts/telemetry/anonymous-counts";
import { isInstallGuideId, type InstallSourcePlan } from "@stella/contracts/install-source";
import {
  getAnonymousCountsEnabled,
  getOnboardingCompleted,
  loadLocalPreferences,
  setAnonymousCountsEnabled,
} from "@stella/node-shared/preferences/local-preferences";
import { gitRaw } from "@stella/node-shared/app-source/git.js";
import { releaseLabel } from "./release-info.js";
import { ensureInstallIdentity } from "./install-identity.js";

type CountsState = {
  installId: string;
  recorded: Record<string, true>;
  lastActiveDay: string | null;
  firstRunAtMs?: number;
  day1Messages?: number;
  turnErrorDay?: string;
  turnErrorsThatDay?: number;
  queue: AnonymousCountItem[];
};

const DAY_MS = 24 * 60 * 60_000;

/** A Linux install's session type and desktop for its `active_day`: names from fixed lists only. */
const linuxSession = (): { session: LinuxSessionType; desktop: LinuxDesktop } | null => {
  if (process.platform !== "linux") return null;
  const env = process.env;
  const declared = env.XDG_SESSION_TYPE?.trim().toLowerCase() ?? "";
  const session: LinuxSessionType = (LINUX_SESSION_TYPES as readonly string[]).includes(declared)
    ? (declared as LinuxSessionType)
    : env.WAYLAND_DISPLAY
      ? "wayland"
      : env.DISPLAY
        ? "x11"
        : "unknown";
  const names = [env.XDG_CURRENT_DESKTOP, env.XDG_SESSION_DESKTOP, env.DESKTOP_SESSION]
    .flatMap((value) => (value ?? "").split(":"))
    .map((name) => name.trim().toLowerCase().replace(/^x-/, ""));
  const alias: Record<string, LinuxDesktop> = { plasma: "kde", plasmawayland: "kde", "ubuntu": "gnome", "gnome-classic": "gnome", "pop": "cosmic" };
  const desktop =
    names.map((name) => (LINUX_DESKTOPS as readonly string[]).includes(name) ? (name as LinuxDesktop) : undefined).find(Boolean) ??
    names.map((name) => alias[name]).find(Boolean) ??
    "other";
  return { session, desktop };
};

const RETURNED_FROM_REF = "refs/stella/returned-from";

/**
 * Whether the launcher healed a start that failed and Stella still runs the
 * result: it went back from a version that couldn't start and Stella is still
 * behind it (<root>/engine-fallback lists the trees it left, "<tree>
 * <engine|electron>"; refs/stella/returned-from is the version it left, and an
 * update past that version ends the fallback), or it runs a version
 * stella-engine couldn't start on Electron (<root>/electron-fallback names its
 * tree, until HEAD moves on).
 */
const onEngineFallback = async (appDir: string | null | undefined): Promise<boolean> => {
  const root = process.env.STELLA_LAUNCHER_DATA_DIR?.trim();
  if (!root || !appDir) return false;
  const git = (args: string[]) =>
    gitRaw(appDir, args, { background: true, timeoutMs: 10_000 }).catch(() => null);
  const onElectron = (await readFile(path.join(root, "electron-fallback"), "utf8").catch(() => "")).trim();
  if (onElectron && process.versions.electron) {
    const head = await git(["rev-parse", "HEAD^{tree}"]);
    if (head?.code === 0 && head.stdout.trim() === onElectron) return true;
  }
  const list = await readFile(path.join(root, "engine-fallback"), "utf8").catch(() => "");
  if (!list.trim()) return false;
  const left = await git(["rev-parse", "--verify", "--quiet", `${RETURNED_FROM_REF}^{tree}`]);
  const tree = left?.code === 0 ? left.stdout.trim() : "";
  if (!tree || !list.split("\n").some((line) => line.split(" ")[0] === tree)) return false;
  const passed = await git(["merge-base", "--is-ancestor", RETURNED_FROM_REF, "HEAD"]);
  return passed?.code === 1;
};

/** The app engine running this process (always Rune now), and whether it is a fallback. */
const appEngine = async (
  appDir: string | null | undefined,
): Promise<{ appEngine: AppEngine; appEngineReason?: AppEngineReason }> =>
  (await onEngineFallback(appDir)) ? { appEngine: "rune", appEngineReason: "fallback" } : { appEngine: "rune" };

/**
 * The batch with the `active_day` fields an older telemetry worker refuses
 * left out: first the app engine, then the Linux session too.
 */
const withoutNewerFields = (
  batch: AnonymousCountsBatch,
  keep: "session" | "none",
): AnonymousCountsBatch | null => {
  const strip = (event: AnonymousCountEvent): AnonymousCountEvent => {
    if (event.type !== "active_day") return event;
    return keep === "session" && event.session
      ? { type: "active_day", session: event.session, ...(event.desktop ? { desktop: event.desktop } : {}) }
      : { type: "active_day" };
  };
  let changed = false;
  const events = batch.events.map((item) => {
    const event = strip(item.event);
    if (Object.keys(event).length === Object.keys(item.event).length) return item;
    changed = true;
    return { ...item, event };
  });
  return changed ? { ...batch, events } : null;
};

/**
 * The batch with the engine and failure values an older telemetry worker
 * refuses swapped for the ones it took before ("gemini" was "api_key").
 */
const withOlderValues = (batch: AnonymousCountsBatch): AnonymousCountsBatch | null => {
  let changed = false;
  const events = batch.events.map((item) => {
    const event = item.event;
    const engine = "engine" in event ? ANONYMOUS_COUNT_LATER_ENGINES[event.engine] : undefined;
    const kind = "kind" in event ? ANONYMOUS_COUNT_LATER_TURN_ERROR_KINDS[event.kind] : undefined;
    if (!engine && !kind) return item;
    changed = true;
    return { ...item, event: { ...event, ...(engine ? { engine } : {}), ...(kind ? { kind } : {}) } as AnonymousCountEvent };
  });
  return changed ? { ...batch, events } : null;
};

/** The batch without the events an older telemetry worker refuses. */
const withoutLaterEvents = (batch: AnonymousCountsBatch): AnonymousCountsBatch | null => {
  const events = batch.events.filter((item) => !ANONYMOUS_COUNT_LATER_EVENTS.has(item.event.type));
  if (events.length === batch.events.length) return null;
  return events.length > 0 ? { ...batch, events } : null;
};

const onceKey = anonymousCountOnceKey;

/**
 * The counts file or the install id can't be read right now (an antivirus or
 * indexer holding it, a permission hiccup): nothing is decided, written or
 * sent until it can, and the queue on disk is kept as it is.
 */
class CountsUnavailable extends Error {}

export type AnonymousCountsStatus = { available: boolean; enabled: boolean };

type AnonymousCountsOptions = {
  stellaDataDirPath: string;
  environment: "development" | "production";
  isSignedIn: () => Promise<boolean>;
  /** Signed in to a Stella account (not a signed-out trial). */
  hasAccount: () => boolean;
  isSelfHosted: () => boolean;
  getStellaAppDir?: () => string | null | undefined;
};

const MAX_QUEUE = 50;
const TICK_MS = 30 * 60_000;
const START_DELAY_MS = 5_000;
const SEND_TIMEOUT_MS = 10_000;
/** The worker takes counts up to 30 days old; older ones are dropped here too, so nothing waits forever. */
const MAX_EVENT_AGE_MS = 30 * DAY_MS;
/** A file this young that doesn't parse may be mid-write; older, it is damaged. */
const SETTLE_MS = 30_000;
/** Waits before sending again after the worker couldn't be reached or asked for a later try. */
const RETRY_DELAYS_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000, TICK_MS];
/** Counts asked for while the counts file couldn't be read, tried again on the next round. */
const MAX_PENDING = 20;

/**
 * The queue as kept: counts older than the worker takes are dropped, and when
 * it is over its size the oldest repeatable counts go first. Counts an
 * install sends once (first_run and the rest) are never dropped for room.
 */
const trimQueue = (queue: AnonymousCountItem[], now = Date.now()): AnonymousCountItem[] => {
  const fresh = queue.filter((item) => item.occurredAtMs >= now - MAX_EVENT_AGE_MS);
  let extra = fresh.length - MAX_QUEUE;
  if (extra <= 0) return fresh;
  return fresh.filter((item) => {
    if (extra > 0 && onceKey(item.event) === null) {
      extra -= 1;
      return false;
    }
    return true;
  });
};

/** What a send got back: taken (with the worker's per-event answer, when it gives one), refused, or try later. */
type SendResult =
  | { outcome: "sent"; stored: Set<string> | null; rejected: Set<string>; deferred: Set<string> }
  | { outcome: "drop" }
  | { outcome: "retry" };

const localDay = (date = new Date()): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/**
 * A launcher test install counts in the development dataset: a test root
 * (STELLA_LAUNCHER_ROOT, which the launchers hand on as
 * STELLA_LAUNCHER_USER_DATA_DIR), a local launcher build (version 0), or a
 * launcher built without publishing it (STELLA_LAUNCHER_PUBLISHED=0: a branch
 * run's artifact or a local build given a version number). Launchers from
 * before that variable leave it unset and count as published. Agents'
 * first-install runs otherwise show up as new production installs.
 */
const countsEnvironment = (
  environment: AnonymousCountsOptions["environment"],
): AnonymousCountsOptions["environment"] => {
  if (environment !== "production") return environment;
  const testRoot = Boolean(process.env.STELLA_LAUNCHER_USER_DATA_DIR?.trim());
  const unpublishedLauncher =
    process.env.STELLA_LAUNCHER_VERSION?.trim() === "0" ||
    process.env.STELLA_LAUNCHER_PUBLISHED?.trim() === "0";
  return testRoot || unpublishedLauncher ? "development" : environment;
};

const platform = (): AnonymousCountPlatform | null =>
  (ANONYMOUS_COUNT_PLATFORMS as readonly string[]).includes(process.platform)
    ? (process.platform as AnonymousCountPlatform)
    : null;

export const classifyAnonymousCountEngine = (
  stellaDataDir: string,
  signedIn: boolean,
): AnonymousCountEngine => {
  const prefs = loadLocalPreferences(stellaDataDir);
  if (prefs.agentRuntimeEngine === "claude_code_local") return "claude_code";
  if (prefs.agentRuntimeEngine === "codex_cli") return "chatgpt";
  const provider = prefs.modelOverrides?.orchestrator?.split("/")[0]?.trim();
  if (provider === "local") return "local";
  if (provider === "chatgpt") return "chatgpt";
  if (provider === "antigravity") return "gemini";
  if (provider && provider !== "stella") return "api_key";
  return signedIn ? "stella" : "none";
};

/** The Claude, ChatGPT or Gemini plan this computer's assistant runs on, if any. */
const connectedPlan = (stellaDataDir: string): InstallSourcePlan | null => {
  const prefs = loadLocalPreferences(stellaDataDir);
  if (prefs.agentRuntimeEngine === "claude_code_local") return "claude";
  if (prefs.agentRuntimeEngine === "codex_cli") return "chatgpt";
  const provider = prefs.modelOverrides?.orchestrator?.split("/")[0]?.trim();
  if (provider === "chatgpt") return "chatgpt";
  if (provider === "antigravity") return "gemini";
  return null;
};

export class AnonymousCounts {
  private readonly statePath: string;
  private state: CountsState | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private retries = 0;
  private sending = false;
  /** Aborts a send in flight when the counts are turned off. */
  private inFlight: AbortController | null = null;
  /** Counts asked for while the counts file couldn't be read. */
  private pending: Array<() => Promise<boolean>> = [];
  private readonly environment: AnonymousCountsOptions["environment"];

  constructor(private readonly options: AnonymousCountsOptions) {
    this.environment = countsEnvironment(options.environment);
    this.statePath = path.join(
      options.stellaDataDirPath,
      "telemetry",
      "anonymous-counts.json",
    );
  }

  private available(): boolean {
    return ANONYMOUS_COUNTS_ENABLED && platform() !== null && !this.options.isSelfHosted();
  }

  private active(): boolean {
    return this.available() && getAnonymousCountsEnabled(this.options.stellaDataDirPath);
  }

  status(): AnonymousCountsStatus {
    return {
      available: this.available(),
      enabled: getAnonymousCountsEnabled(this.options.stellaDataDirPath),
    };
  }

  start(): void {
    if (!this.available() || this.timer) return;
    // first_run is written down at once, so a quit in the first seconds can't lose it;
    // it is sent with the rest a few seconds in (or on the next start).
    if (this.active()) void this.ensureFirstRun().catch(() => undefined);
    const tick = () => void this.tick();
    setTimeout(tick, START_DELAY_MS).unref();
    this.timer = setInterval(tick, TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  async setEnabled(enabled: boolean): Promise<AnonymousCountsStatus> {
    setAnonymousCountsEnabled(this.options.stellaDataDirPath, enabled);
    if (!enabled) {
      // Turned off: nothing more leaves, including what was waiting or on its way.
      this.inFlight?.abort();
      this.pending = [];
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = null;
      await this.clearQueue();
    } else {
      this.start();
      void this.tick();
    }
    return this.status();
  }

  async record(request: AnonymousCountRequest): Promise<void> {
    if (!this.active()) return;
    const queued = await this.attempt(async () => {
      await this.ensureFirstRun();
      const planQueued = await this.notePlan();
      const signInQueued = await this.noteSignedIn();
      const resolved = await this.resolve(request);
      return resolved || planQueued || signInQueued;
    });
    if (queued) void this.flush();
  }

  /**
   * Runs `work`; when the counts file can't be read right now, keeps it to run
   * again on the next round (a tick or a retry) instead of losing the count.
   */
  private async attempt(work: () => Promise<boolean>): Promise<boolean> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof CountsUnavailable)) throw error;
      if (this.pending.length < MAX_PENDING) this.pending.push(work);
      this.scheduleRetry();
      return false;
    }
  }

  /** Runs the counts held back while the counts file couldn't be read. */
  private async runPending(): Promise<void> {
    const waiting = this.pending;
    this.pending = [];
    for (const [index, work] of waiting.entries()) {
      if (!this.active()) return;
      try {
        await work();
      } catch (error) {
        // Still unreadable: keep this one and the rest, in order, for the next round.
        this.pending = [...waiting.slice(index), ...this.pending].slice(0, MAX_PENDING);
        if (!(error instanceof CountsUnavailable)) throw error;
        return;
      }
    }
  }

  private async clearQueue(): Promise<void> {
    await this.serial(async () => {
      const state = await this.load();
      state.queue = [];
      await this.save(state);
    }).catch(async (error: unknown) => {
      if (!(error instanceof CountsUnavailable)) throw error;
      // Can't read it now: try again shortly, so turning the counts off always empties the queue.
      setTimeout(() => void this.clearQueue().catch(() => undefined), RETRY_DELAYS_MS[0]).unref();
    });
  }

  /** A new install's first Claude, ChatGPT or Gemini plan, however it was connected. */
  private notePlan(): Promise<boolean> {
    const plan = connectedPlan(this.options.stellaDataDirPath);
    return plan ? this.planConnected(plan) : Promise.resolve(false);
  }

  /** Counted for installs whose first run was counted, so updating installs that already had a plan don't show up. */
  private planConnected(plan: InstallSourcePlan): Promise<boolean> {
    return this.enqueueWhen((state) => {
      const key = `plan_connected:${plan}`;
      if (state.firstRunAtMs === undefined || state.recorded[key]) return null;
      state.recorded[key] = true;
      return { type: "plan_connected", plan };
    });
  }

  /**
   * A new install's first sign-in to a Stella account, once. Counted for
   * installs whose first run was counted, so updating installs that were
   * already signed in don't show up.
   */
  private noteSignedIn(): Promise<boolean> {
    if (!this.options.hasAccount()) return Promise.resolve(false);
    return this.enqueueWhen((state) => {
      if (state.firstRunAtMs === undefined || state.recorded.signed_in) return null;
      state.recorded.signed_in = true;
      return { type: "signed_in" };
    });
  }

  /** The account changed: count a new install's first sign-in as it happens. */
  async accountChanged(): Promise<void> {
    if (!this.active()) return;
    const queued = await this.attempt(async () => {
      await this.ensureFirstRun();
      return await this.noteSignedIn();
    });
    if (queued) void this.flush();
  }

  /** The stella.sh guide this install was downloaded from, once. */
  async recordInstallSource(guide: string): Promise<void> {
    if (!this.active() || !isInstallGuideId(guide)) return;
    const queued = await this.attempt(async () => {
      await this.ensureFirstRun();
      return await this.enqueueOnce({ type: "install_source", guide });
    });
    if (queued) void this.flush();
  }

  private async engine(): Promise<AnonymousCountEngine> {
    return classifyAnonymousCountEngine(
      this.options.stellaDataDirPath,
      await this.options.isSignedIn().catch(() => false),
    );
  }

  private async resolve(request: AnonymousCountRequest): Promise<boolean> {
    switch (request?.type) {
      case "engine_chosen":
      case "first_reply":
        return await this.enqueueOnce({ type: request.type, engine: await this.engine() });
      case "setup_step":
        return isSetupStep(request.step)
          ? await this.enqueueOnce({ type: "setup_step", step: request.step })
          : false;
      case "plan_connected":
        return isInstallSourcePlan(request.plan) ? await this.planConnected(request.plan) : false;
      case "message_sent": {
        const engine = await this.engine();
        return await this.enqueueWhen((state) => {
          const firstRunAt = state.firstRunAtMs;
          if (firstRunAt === undefined || Date.now() - firstRunAt > DAY_MS) return null;
          const n = (state.day1Messages ?? 0) + 1;
          if (n > DAY1_MESSAGE_CAP) return null;
          state.day1Messages = n;
          return { type: "day1_message", n, engine };
        });
      }
      case "turn_error": {
        if (!isTurnErrorKind(request.kind)) return false;
        const kind = request.kind;
        const engine = await this.engine();
        const counted = await this.enqueueWhen((state) => {
          const today = localDay();
          const count = state.turnErrorDay === today ? (state.turnErrorsThatDay ?? 0) : 0;
          if (count >= TURN_ERRORS_PER_DAY) return null;
          state.turnErrorDay = today;
          state.turnErrorsThatDay = count + 1;
          return { type: "turn_error", kind, engine };
        });
        if (counted && isTurnErrorCause(request.cause)) {
          const cause = request.cause;
          await this.enqueueWhen(() => ({ type: "turn_error_cause", kind, cause, engine }));
        }
        return counted;
      }
      default:
        return false;
    }
  }

  private async ensureFirstRun(): Promise<void> {
    await this.enqueueOnce({
      type: "first_run",
      existingInstall: getOnboardingCompleted(this.options.stellaDataDirPath),
    });
  }

  private async tick(): Promise<void> {
    if (!this.active()) return;
    await this.attempt(async () => {
      await this.ensureFirstRun();
      await this.notePlan();
      await this.noteSignedIn();
      const recorded = (await this.serial(() => this.load())).lastActiveDay === localDay();
      const engine = recorded ? {} : await appEngine(this.options.getStellaAppDir?.());
      return await this.enqueueWhen((state) => {
        const today = localDay();
        if (state.lastActiveDay === today) return null;
        state.lastActiveDay = today;
        return { type: "active_day", ...linuxSession(), ...engine };
      });
    }).catch(() => false);
    await this.flush();
  }

  private enqueueOnce(event: AnonymousCountEvent): Promise<boolean> {
    return this.enqueueWhen((state) => {
      const key = onceKey(event);
      if (!key || state.recorded[key]) return null;
      state.recorded[key] = true;
      if (event.type === "first_run" && !event.existingInstall) state.firstRunAtMs = Date.now();
      return event;
    });
  }

  private enqueueWhen(
    decide: (state: CountsState) => AnonymousCountEvent | null,
  ): Promise<boolean> {
    return this.serial(async () => {
      const state = await this.load();
      const event = decide(state);
      if (!event) return false;
      if (state.queue.length < MAX_QUEUE || onceKey(event) !== null) {
        state.queue.push({ eventId: randomUUID(), occurredAtMs: Date.now(), event });
        state.queue = trimQueue(state.queue);
      }
      await this.save(state);
      return true;
    });
  }

  /**
   * Sends what is queued until the worker has answered for every count. A count
   * leaves the queue only when the worker stored it (or says it never will take
   * it); one it couldn't take yet, or a send that didn't get through, is sent
   * again with the same event ID, so the counts ledger keeps it once.
   */
  async flush(): Promise<void> {
    if (this.sending || !this.active()) return;
    const currentPlatform = platform();
    if (!currentPlatform) return;
    this.sending = true;
    let release: string | undefined;
    let again = false;
    try {
      await this.runPending();
      // Counts held back in this round: sent again on the next one, never blocking the ones behind them.
      const later = new Set<string>();
      while (this.active()) {
        const state = await this.serial(() => this.load());
        const events = state.queue
          .filter((item) => !later.has(item.eventId))
          .slice(0, ANONYMOUS_COUNTS_MAX_EVENTS);
        if (events.length === 0) break;
        release ??= await releaseLabel(this.options.getStellaAppDir?.());
        const batch: AnonymousCountsBatch = {
          schemaVersion: ANONYMOUS_COUNTS_SCHEMA_VERSION,
          environment: this.environment,
          installId: state.installId,
          release,
          platform: currentPlatform,
          events,
        };
        const answer = await this.deliver(batch);
        if (answer === "retry") {
          again = true;
          return;
        }
        const { done, keep } = answer;
        for (const id of keep) later.add(id);
        if (done.size > 0) {
          await this.serial(async () => {
            const latest = await this.load();
            latest.queue = latest.queue.filter((item) => !done.has(item.eventId));
            await this.save(latest);
          });
        }
      }
      again = later.size > 0;
      if (!again) this.retries = 0;
    } catch (error) {
      again = true;
      if (!(error instanceof CountsUnavailable)) throw error;
    } finally {
      this.sending = false;
      if (again) this.scheduleRetry();
    }
  }

  /** The next flush, sooner after a first miss and backing off to the regular round. */
  private scheduleRetry(): void {
    if (this.retryTimer || !this.active()) return;
    const delay = RETRY_DELAYS_MS[Math.min(this.retries, RETRY_DELAYS_MS.length - 1)]!;
    this.retries += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
    this.retryTimer.unref();
  }

  /**
   * One batch to the worker, and which of its counts are finished with (`done`:
   * stored, or refused for good) and which wait for a later round (`keep`).
   * "retry" when the worker couldn't be reached: everything stays.
   */
  private async deliver(
    batch: AnonymousCountsBatch,
  ): Promise<"retry" | { done: Set<string>; keep: Set<string> }> {
    const ids = batch.events.map((item) => item.eventId);
    const answered = (result: SendResult & { outcome: "sent" }, sentIds: string[]) => {
      // A worker with the counts ledger answers for each count; one from before it took them all.
      const stored = result.stored ?? new Set(sentIds);
      const done = new Set([...stored, ...result.rejected].filter((id) => ids.includes(id)));
      return { done, keep: new Set(ids.filter((id) => !done.has(id))) };
    };
    let result = await this.send(batch);
    if (result.outcome === "retry") return "retry";
    if (result.outcome === "sent") return answered(result, ids);

    // An older telemetry worker refused the batch. It refuses newer engine and
    // failure values: send them as it knew them (the same events, under the same IDs).
    const asOlder = withOlderValues(batch);
    if (asOlder) result = await this.send(asOlder);
    if (result.outcome === "retry") return "retry";
    if (result.outcome === "sent") return answered(result, ids);
    const sent = asOlder ?? batch;
    // It refuses newer events: send the rest, and keep those for once the worker knows them.
    const older = withoutLaterEvents(sent);
    let attempt = older ?? sent;
    if (older) result = await this.send(older);
    for (const keep of ["session", "none"] as const) {
      if (result.outcome !== "drop") break;
      const stripped = withoutNewerFields(attempt, keep);
      if (!stripped) continue;
      attempt = stripped;
      result = await this.send(stripped);
    }
    if (result.outcome === "retry") return "retry";
    if (result.outcome === "sent") return answered(result, attempt.events.map((item) => item.eventId));
    // Still refused. A repeatable count goes; one sent once per install (first_run
    // and the rest) waits for a worker that takes it, up to the age the worker takes.
    const done = new Set(
      batch.events
        .filter((item) => onceKey(item.event) === null && !ANONYMOUS_COUNT_LATER_EVENTS.has(item.event.type))
        .map((item) => item.eventId),
    );
    return { done, keep: new Set(ids.filter((id) => !done.has(id))) };
  }

  private async send(batch: AnonymousCountsBatch): Promise<SendResult> {
    const endpoint =
      process.env.STELLA_ANONYMOUS_COUNTS_ENDPOINT?.trim() ||
      ANONYMOUS_COUNTS_ENDPOINTS[this.environment];
    if (!this.active()) return { outcome: "retry" };
    const controller = new AbortController();
    this.inFlight = controller;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(batch),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
      });
      if (response.ok) {
        const body: unknown = await response.json().catch(() => null);
        if (!isAnonymousCountsAck(body)) {
          return { outcome: "sent", stored: null, rejected: new Set(), deferred: new Set() };
        }
        return {
          outcome: "sent",
          stored: new Set(body.stored),
          rejected: new Set(body.rejected),
          deferred: new Set(body.deferred),
        };
      }
      if (response.status === 429 || response.status >= 500) return { outcome: "retry" };
      return { outcome: "drop" };
    } catch {
      return { outcome: "retry" };
    } finally {
      if (this.inFlight === controller) this.inFlight = null;
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /**
   * The counts state, read once and then kept in memory. Throws
   * CountsUnavailable while the file or the install id can't be read: then
   * nothing is written, so a passing lock never turns into a new install or an
   * emptied queue.
   */
  private async load(): Promise<CountsState> {
    if (this.state) return this.state;
    let parsed: Partial<CountsState> | null = null;
    let damaged = false;
    try {
      parsed = JSON.parse(await readFile(this.statePath, "utf8")) as Partial<CountsState>;
      if (!parsed || typeof parsed !== "object") damaged = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        if (!(error instanceof SyntaxError)) throw new CountsUnavailable("counts file unreadable");
        // Unparsable: mid-write if it is young, else damaged.
        const age = await stat(this.statePath).then((info) => Date.now() - info.mtimeMs, () => null);
        if (age === null || age < SETTLE_MS) throw new CountsUnavailable("counts file not settled");
        damaged = true;
      }
    }
    // The install id first, before this file is written: an older install's id is read from it.
    const identity = await ensureInstallIdentity(this.options.stellaDataDirPath);
    if (!identity) throw new CountsUnavailable("install id unavailable");
    if (damaged) {
      // Kept beside it for a look later. What it said was sent once is lost, but the
      // counts ledger keeps one first_run (and each other once-only count) per install.
      await rename(this.statePath, `${this.statePath}.damaged-${Date.now()}`).catch(() => undefined);
      parsed = null;
    }
    const state: CountsState = {
      installId: identity.installId,
      recorded:
        parsed?.recorded && typeof parsed.recorded === "object" ? parsed.recorded : {},
      lastActiveDay:
        typeof parsed?.lastActiveDay === "string" ? parsed.lastActiveDay : null,
      ...(typeof parsed?.firstRunAtMs === "number" ? { firstRunAtMs: parsed.firstRunAtMs } : {}),
      ...(typeof parsed?.day1Messages === "number" ? { day1Messages: parsed.day1Messages } : {}),
      ...(typeof parsed?.turnErrorDay === "string" ? { turnErrorDay: parsed.turnErrorDay } : {}),
      ...(typeof parsed?.turnErrorsThatDay === "number"
        ? { turnErrorsThatDay: parsed.turnErrorsThatDay }
        : {}),
      queue: Array.isArray(parsed?.queue)
        ? trimQueue(
            parsed.queue.filter(
              (item) =>
                Boolean(item && typeof item === "object") &&
                isAnonymousCountsInstallId(item.eventId) &&
                Number.isSafeInteger(item.occurredAtMs) &&
                Boolean(item.event && typeof item.event === "object"),
            ),
          )
        : [],
    };
    this.state = state;
    // installId stays mirrored here for launchers from before install-id.
    if (!parsed || parsed.installId !== state.installId) await this.save(state);
    return state;
  }

  private async save(state: CountsState): Promise<void> {
    this.state = state;
    await mkdir(path.dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, this.statePath);
  }
}
