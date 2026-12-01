import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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

const onceKey = (event: AnonymousCountEvent): string | null => {
  switch (event.type) {
    case "first_run":
    case "engine_chosen":
    case "first_reply":
    case "found_via":
    case "install_source":
    case "signed_in":
      return event.type;
    case "setup_step":
      return `setup_step:${event.step}`;
    case "plan_connected":
      return `plan_connected:${event.plan}`;
    default:
      return null;
  }
};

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
  private sending = false;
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
    const tick = () => void this.tick();
    setTimeout(tick, START_DELAY_MS).unref();
    this.timer = setInterval(tick, TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async setEnabled(enabled: boolean): Promise<AnonymousCountsStatus> {
    setAnonymousCountsEnabled(this.options.stellaDataDirPath, enabled);
    if (!enabled) {
      await this.serial(async () => {
        const state = await this.load();
        state.queue = [];
        await this.save(state);
      });
    } else {
      this.start();
      void this.tick();
    }
    return this.status();
  }

  async record(request: AnonymousCountRequest): Promise<void> {
    if (!this.active()) return;
    await this.ensureFirstRun();
    const planQueued = await this.notePlan();
    const signInQueued = await this.noteSignedIn();
    const queued = await this.resolve(request);
    if (!queued && !planQueued && !signInQueued) return;
    void this.flush();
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
    await this.ensureFirstRun();
    if (await this.noteSignedIn()) void this.flush();
  }

  /** The stella.sh guide this install was downloaded from, once. */
  async recordInstallSource(guide: string): Promise<void> {
    if (!this.active() || !isInstallGuideId(guide)) return;
    await this.ensureFirstRun();
    if (await this.enqueueOnce({ type: "install_source", guide })) void this.flush();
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
    await this.ensureFirstRun();
    await this.notePlan();
    await this.noteSignedIn();
    const recorded = (await this.serial(() => this.load())).lastActiveDay === localDay();
    const engine = recorded ? {} : await appEngine(this.options.getStellaAppDir?.());
    await this.enqueueWhen((state) => {
      const today = localDay();
      if (state.lastActiveDay === today) return null;
      state.lastActiveDay = today;
      return { type: "active_day", ...linuxSession(), ...engine };
    });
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
      }
      await this.save(state);
      return true;
    });
  }

  async flush(): Promise<void> {
    if (this.sending || !this.active()) return;
    const currentPlatform = platform();
    if (!currentPlatform) return;
    this.sending = true;
    let release: string | undefined;
    try {
      while (this.active()) {
        const state = await this.serial(() => this.load());
        const events = state.queue.slice(0, ANONYMOUS_COUNTS_MAX_EVENTS);
        if (events.length === 0) return;
        release ??= await releaseLabel(this.options.getStellaAppDir?.());
        const batch: AnonymousCountsBatch = {
          schemaVersion: ANONYMOUS_COUNTS_SCHEMA_VERSION,
          environment: this.environment,
          installId: state.installId,
          release,
          platform: currentPlatform,
          events,
        };
        let outcome = await this.send(batch);
        // An older telemetry worker refuses newer engine and failure values:
        // send them as it knew them (the same events, under the same IDs).
        const asOlder = outcome === "drop" ? withOlderValues(batch) : null;
        if (asOlder) outcome = await this.send(asOlder);
        const sent = asOlder ?? batch;
        // An older telemetry worker refuses the newer events: send the rest,
        // and keep those for a later flush, once the worker knows them.
        if (outcome === "drop" && sent.events.every((item) => ANONYMOUS_COUNT_LATER_EVENTS.has(item.event.type))) return;
        const older = outcome === "drop" ? withoutLaterEvents(sent) : null;
        if (older) outcome = await this.send(older);
        for (const keep of ["session", "none"] as const) {
          const stripped = outcome === "drop" ? withoutNewerFields(older ?? sent, keep) : null;
          if (stripped) outcome = await this.send(stripped);
        }
        if (outcome === "retry") return;
        const done = new Set((older && outcome === "sent" ? older : batch).events.map((item) => item.eventId));
        await this.serial(async () => {
          const latest = await this.load();
          latest.queue = latest.queue.filter((item) => !done.has(item.eventId));
          await this.save(latest);
        });
        if (older && outcome === "sent") return;
      }
    } finally {
      this.sending = false;
    }
  }

  private async send(batch: AnonymousCountsBatch): Promise<"sent" | "drop" | "retry"> {
    const endpoint =
      process.env.STELLA_ANONYMOUS_COUNTS_ENDPOINT?.trim() ||
      ANONYMOUS_COUNTS_ENDPOINTS[this.environment];
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (response.ok) return "sent";
      if (response.status === 429 || response.status >= 500) return "retry";
      return "drop";
    } catch {
      return "retry";
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async load(): Promise<CountsState> {
    if (this.state) return this.state;
    let parsed: Partial<CountsState> | null = null;
    try {
      parsed = JSON.parse(await readFile(this.statePath, "utf8")) as Partial<CountsState>;
    } catch {
      parsed = null;
    }
    const state: CountsState = {
      installId: isAnonymousCountsInstallId(parsed?.installId)
        ? parsed.installId
        : randomUUID(),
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
      queue: Array.isArray(parsed?.queue) ? parsed.queue.slice(-MAX_QUEUE) : [],
    };
    this.state = state;
    if (!parsed) await this.save(state);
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
