import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  ANONYMOUS_COUNTS_ALLOWED_FILE,
  ANONYMOUS_COUNTS_OFF_FILE,
} from "@stella/contracts/telemetry/anonymous-counts";
import { loadLocalPreferences } from "@stella/node-shared/preferences/local-preferences";

/**
 * Written once this install's first message got its first answer (the `first_reply` count, on any AI). From then
 * on, signed out on the user's own AI, nothing is counted.
 */
const FIRST_REPLY_SEEN_FILE = "first-reply-seen";
/** Left by #87's "a message to Stella's model starts counting" rule; no longer read. */
const RETIRED_STELLA_MODEL_IN_USE_FILE = "stella-model-in-use";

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
  private firstReplySeenCache = false;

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
    if (!this.firstReplySeen() && this.firstReplyCountedEarlier()) this.noteFirstReply();
  }

  eligible(): boolean {
    if (this.safeHasAccount()) return true;
    if (!this.firstReplySeen()) return true;
    try {
      return runsOnStellaModel(this.options.stellaDataDirPath);
    } catch {
      return false;
    }
  }

  /** This install's first message has had its first answer (see FIRST_REPLY_SEEN_FILE). */
  firstReplySeen(): boolean {
    if (this.firstReplySeenCache) return true;
    if (existsSync(path.join(this.telemetryDir, FIRST_REPLY_SEEN_FILE))) {
      this.firstReplySeenCache = true;
      return true;
    }
    return false;
  }

  /** The first answer arrived (after its count was written down and, where it could be, sent). */
  noteFirstReply(): void {
    this.firstReplySeenCache = true;
    try {
      mkdirSync(this.telemetryDir, { recursive: true, mode: 0o700 });
      writeFileSync(path.join(this.telemetryDir, FIRST_REPLY_SEEN_FILE), String(Date.now()), { mode: 0o600 });
    } catch {
      // Held in memory for this run; the counts file's own record of first_reply is read on later runs.
    }
  }

  /**
   * At start, an install from before FIRST_REPLY_SEEN_FILE whose first reply was already counted and sent (not
   * still waiting in the counts queue, which this run sends first).
   */
  private firstReplyCountedEarlier(): boolean {
    try {
      const parsed = JSON.parse(readFileSync(path.join(this.telemetryDir, "anonymous-counts.json"), "utf8")) as {
        recorded?: { first_reply?: unknown };
        queue?: Array<{ event?: { type?: unknown } }>;
      } | null;
      if (parsed?.recorded?.first_reply !== true) return false;
      return !(Array.isArray(parsed.queue) && parsed.queue.some((item) => item?.event?.type === "first_reply"));
    } catch {
      return false;
    }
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