import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  ANONYMOUS_COUNTS_ALLOWED_FILE,
  ANONYMOUS_COUNTS_OFF_FILE,
} from "@stella/contracts/telemetry/anonymous-counts";
import { loadLocalPreferences } from "@stella/node-shared/preferences/local-preferences";

/**
 * The cutoff of an install signed out on its own AI, at its first answer (the `first_reply` count, on any AI):
 * absent while open; {"state":"closing"} from the first answer until what was counted up to it has been sent
 * (nothing new is counted meanwhile); {"state":"closed"} after. Signed out on the user's own AI, nothing is
 * counted once closing, and nothing is sent once closed.
 */
const FIRST_REPLY_SEEN_FILE = "first-reply-seen";
/** Left by #87's "a message to Stella's model starts counting" rule; no longer read. */
const RETIRED_STELLA_MODEL_IN_USE_FILE = "stella-model-in-use";
/** The UI's own note that it saw this install's first answer (answered-sends.ts), in <data>/ui-state.json. */
const UI_FIRST_REPLY_KEY = "stella:anonymous-counts:first-reply";
/** A closing cutoff whose counts couldn't be sent in this long is closed anyway; they are dropped. */
const CLOSING_MAX_MS = 3 * 24 * 60 * 60_000;

export type FirstReplyCutoff = "open" | "closing" | "closed";

/**
 * Whether this computer's assistant runs on Stella's own models (Starter AI while signed out, Stella's hosted
 * models signed in), which is also where a new install starts before anything is chosen: no Claude, ChatGPT or
 * Gemini plan, no API key of another provider, no local model.
 */
export const runsOnStellaModel = (stellaDataDir: string): boolean => {
  const prefs = loadLocalPreferences(stellaDataDir);
  if (prefs.agentRuntimeEngine === "claude_code_local" || prefs.agentRuntimeEngine === "codex_cli") return false;
  const provider = prefs.modelOverrides?.orchestrator?.split("/")[0]?.trim();
  return !provider || provider === "stella";
};

/**
 * When Stella may send counts and telemetry from this computer, before the user's switches in Settings › Privacy
 * (and the opt-in question where one is asked) decide on top:
 * - signed in to a Stella account: yes;
 * - on Stella's own AI, or nothing chosen yet (a new install starts there): yes, from the first start;
 * - signed out on the user's own AI (Claude, ChatGPT or Gemini plan, an API key, a local model): yes through
 *   choosing it and the first message, until that first message has its answer (the `first_reply` count goes
 *   out); after that no, and nothing waits to be sent later.
 * Read from disk for each decision (no network).
 */
export class TelemetryEligibility {
  private readonly telemetryDir: string;
  private cutoffCache: { state: FirstReplyCutoff; atMs: number } | null = null;

  constructor(
    private readonly options: {
      stellaDataDirPath: string;
      /** Signed in to a Stella account here, from what is stored (no network). */
      hasAccount: () => boolean;
    },
  ) {
    this.telemetryDir = path.join(options.stellaDataDirPath, "telemetry");
    try {
      rmSync(path.join(this.telemetryDir, RETIRED_STELLA_MODEL_IN_USE_FILE), { force: true });
    } catch {}
    if (this.readCutoff() === null) {
      const earlier = this.firstReplyBeforeCutoffFile();
      if (earlier) this.writeCutoff(earlier);
    }
  }

  /** Counts may be sent now: signed in, on Stella's AI (or nothing chosen), or before the cutoff has closed. */
  eligible(): boolean {
    return this.onAccountOrStella() || this.cutoff() !== "closed";
  }

  /** New counts may be made now: as eligible(), but not once the cutoff is closing. */
  mayCount(): boolean {
    return this.onAccountOrStella() || this.cutoff() === "open";
  }

  cutoff(): FirstReplyCutoff {
    const read = this.cutoffCache ?? this.readCutoff();
    if (!read) return "open";
    this.cutoffCache = read;
    if (read.state === "closing" && Date.now() - read.atMs > CLOSING_MAX_MS) {
      this.writeCutoff("closed");
      return "closed";
    }
    return read.state;
  }

  /** The first answer arrived: from now nothing new is counted; what was counted up to it still goes. */
  beginCutoff(): void {
    if (this.cutoff() === "open") this.writeCutoff("closing");
  }

  /** What was counted up to the first answer has been sent (or dropped). */
  finishCutoff(): void {
    if (this.cutoff() !== "closed") this.writeCutoff("closed");
  }

  private onAccountOrStella(): boolean {
    if (this.safeHasAccount()) return true;
    try {
      return runsOnStellaModel(this.options.stellaDataDirPath);
    } catch {
      return false;
    }
  }

  private readCutoff(): { state: FirstReplyCutoff; atMs: number } | null {
    let text: string;
    try {
      text = readFileSync(path.join(this.telemetryDir, FIRST_REPLY_SEEN_FILE), "utf8").trim();
    } catch {
      return null;
    }
    try {
      const parsed = JSON.parse(text) as { state?: unknown; at?: unknown } | number | null;
      if (parsed && typeof parsed === "object" && (parsed.state === "closing" || parsed.state === "closed")) {
        return { state: parsed.state, atMs: typeof parsed.at === "number" ? parsed.at : 0 };
      }
    } catch {}
    // Anything else there (unreadable, or a bare time from an earlier build of this rule) reads as closed.
    return { state: "closed", atMs: 0 };
  }

  private writeCutoff(state: Exclude<FirstReplyCutoff, "open">): void {
    const atMs = Date.now();
    this.cutoffCache = { state, atMs };
    try {
      mkdirSync(this.telemetryDir, { recursive: true, mode: 0o700 });
      writeFileSync(path.join(this.telemetryDir, FIRST_REPLY_SEEN_FILE), JSON.stringify({ state, at: atMs }), {
        mode: 0o600,
      });
    } catch {
      // Held in memory for this run.
    }
  }

  /**
   * At start, an install from before FIRST_REPLY_SEEN_FILE that already had its first answer: its first_reply
   * count still waiting to be sent (closing), or sent (closed); or one whose UI saw the answer while #87 counted
   * nothing (closed: the UI never reports a first answer twice).
   */
  private firstReplyBeforeCutoffFile(): Exclude<FirstReplyCutoff, "open"> | null {
    try {
      const parsed = JSON.parse(readFileSync(path.join(this.telemetryDir, "anonymous-counts.json"), "utf8")) as {
        recorded?: { first_reply?: unknown };
        queue?: Array<{ event?: { type?: unknown } }>;
      } | null;
      if (parsed?.recorded?.first_reply === true) {
        const queued = Array.isArray(parsed.queue) && parsed.queue.some((item) => item?.event?.type === "first_reply");
        return queued ? "closing" : "closed";
      }
    } catch {}
    try {
      const ui = JSON.parse(readFileSync(path.join(this.options.stellaDataDirPath, "ui-state.json"), "utf8")) as Record<
        string,
        unknown
      > | null;
      if (ui?.[UI_FIRST_REPLY_KEY] === "1") return "closed";
    } catch {}
    return null;
  }

  /**
   * The files launchers read before they count or send setup outcomes (they run before Stella and can't tell on
   * their own): `counts-allowed` while counts may go, `counts-off` once they may not. With neither (a new install
   * before Stella's first start) launchers write their counts down and hold them until Stella has decided.
   */
  syncLauncherMarker(allowed: boolean): void {
    const on = path.join(this.telemetryDir, ANONYMOUS_COUNTS_ALLOWED_FILE);
    const off = path.join(this.telemetryDir, ANONYMOUS_COUNTS_OFF_FILE);
    try {
      if (allowed) {
        rmSync(off, { force: true });
        if (existsSync(on)) return;
        mkdirSync(this.telemetryDir, { recursive: true, mode: 0o700 });
        writeFileSync(on, "", { mode: 0o600 });
      } else {
        // Off first, so a launcher never reads "neither" (hold) for a decided off.
        if (!existsSync(off)) {
          mkdirSync(this.telemetryDir, { recursive: true, mode: 0o700 });
          writeFileSync(off, "", { mode: 0o600 });
        }
        rmSync(on, { force: true });
      }
    } catch {
      // Left as it was; the next decision tries again.
    }
  }

  private safeHasAccount(): boolean {
    try {
      return this.options.hasAccount();
    } catch {
      return false;
    }
  }
}