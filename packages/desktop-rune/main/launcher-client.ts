import { app, type BrowserWindow } from "../host/platform/index.ts";
import type { RestoreOutcome } from "./services/auth-service.js";
import { createPublicKey, verify as verifySignature } from "node:crypto";
import { fstatSync } from "node:fs";
import net from "node:net";
import { git, gitRaw } from "@stella/node-shared/app-source/git.js";
import {
  findStagedLauncher,
  startStagedLauncher,
  type StagedLauncher,
} from "./launcher-handover.js";

export const LAUNCHER_RELAUNCH_EXIT_CODE = 75;
const SIGNED_NOTES_REF = "stella-signed";
const SIGN_TIMEOUT_MS = 30_000;

type PendingSign = {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

let present: boolean | null = null;
let channel: net.Socket | null = null;
let buffered = "";
let readySent = false;
let relaunchRequested = false;
let relaunching = false;
let nextSignId = 1;
const pendingSigns = new Map<number, PendingSign>();
let appDir: string | null = null;
// The relaunch moves onto a newer staged launcher (launcher-handover.ts), looked up once per relaunch.
let handover: { plan: StagedLauncher | null; at: number } | null = null;
let heldForHandover: Record<string, unknown> | null = null;
const HANDOVER_LOOKUP_FRESH_MS = 60_000;

const detectLauncher = (): boolean => {
  if (process.env.STELLA_LAUNCHER !== "1") return false;
  if (process.platform === "win32") {
    return Boolean(process.env.STELLA_LAUNCHER_PIPE?.trim());
  }
  try {
    return fstatSync(3).isSocket();
  } catch {
    return false;
  }
};

export const isLauncherPresent = (): boolean => (present ??= detectLauncher());

const send = (message: Record<string, unknown>): boolean => {
  if (!channel || channel.destroyed) return false;
  channel.write(`${JSON.stringify(message)}\n`);
  return true;
};

const handleMessage = (message: Record<string, unknown>) => {
  if (message.op === "sign-result") {
    const pending = pendingSigns.get(Number(message.id));
    if (!pending) return;
    pendingSigns.delete(Number(message.id));
    clearTimeout(pending.timer);
    if (message.ok === true) pending.resolve();
    else pending.reject(new Error(String(message.error ?? "The launcher refused to sign.")));
    return;
  }
  if (message.op === "quit") {
    app.quit();
    return;
  }
  if (message.op === "focus") {
    // Stella was opened again while it runs: the same path as a second instance (the stella://
    // link it was opened with, then the primary window). Answered once the window manager has
    // given the window focus, or with focused:false when it declined (the window asked for
    // attention instead), never before: the launcher shows its own window only for a Stella that
    // doesn't answer at all. `token`: the later launch's activation token (Linux).
    const url = typeof message.url === "string" && message.url ? message.url : null;
    const activationToken = typeof message.token === "string" && message.token ? message.token : undefined;
    let answered = false;
    const onRestored = (outcome: RestoreOutcome) => {
      if (answered) return;
      answered = true;
      if (outcome !== "focused") console.warn(`[launcher] reopened, but the window wasn't focused (${outcome})`);
      // `pending`: the window is still being drawn and takes focus once it shows.
      send({ op: "focused", focused: outcome === "focused", ...(outcome === "pending" ? { pending: true } : {}) });
    };
    app.emit("second-instance", { preventDefault() {} }, url ? [url] : [], process.cwd(), { activationToken, onRestored });
  }
};

const rejectAllPending = (reason: string) => {
  for (const [id, pending] of pendingSigns) {
    clearTimeout(pending.timer);
    pending.reject(new Error(reason));
    pendingSigns.delete(id);
  }
};

export const connectLauncher = (options: { appDir?: string } = {}) => {
  if (options.appDir) appDir = options.appDir;
  if (channel || !isLauncherPresent()) return;
  const socket =
    process.platform === "win32"
      ? net.connect(process.env.STELLA_LAUNCHER_PIPE!.trim())
      : new net.Socket({ fd: 3, readable: true, writable: true });
  channel = socket;
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    let newline = buffered.indexOf("\n");
    while (newline >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      newline = buffered.indexOf("\n");
      if (!line) continue;
      try {
        handleMessage(JSON.parse(line) as Record<string, unknown>);
      } catch {
        console.warn("[launcher] ignored a malformed message");
      }
    }
  });
  socket.on("error", (error) => {
    console.warn(`[launcher] channel error: ${error.message}`);
  });
  socket.on("close", () => {
    channel = null;
    rejectAllPending("The launcher channel closed.");
  });
  socket.unref();

  app.on("browser-window-created", (_event, window: BrowserWindow) => {
    if (readySent) return;
    const ready = () => {
      if (readySent || window.isDestroyed() || (!window.isVisible() && !readyWhileHidden)) return;
      readySent = true;
      paintedHidden = null;
      send({ op: "ready" });
    };
    // The full window is shown only once its page has painted, right after this fires.
    window.once("ready-to-show", () => {
      if (window.isVisible() || readyWhileHidden) ready();
      else {
        paintedHidden = ready;
        window.once("show", ready);
      }
    });
  });
};

// A start that keeps the window hidden on purpose (an update applied while Stella was hidden, as in
// the tray) is ready once a window has painted: waiting for one to show would run into the
// launcher's ready timeout, which takes the version for one that can't start and goes back.
let readyWhileHidden = false;
let paintedHidden: (() => void) | null = null;

export const reportReadyWhileHidden = () => {
  readyWhileHidden = true;
  const ready = paintedHidden;
  paintedHidden = null;
  ready?.();
};

export const holdForRelaunch = (hold: {
  image: string;
  mark: string;
  label: string;
  since: number;
  dark: boolean;
  frame: { x: number; y: number; width: number; height: number };
}) => {
  // The macOS launcher that takes over shows the hold instead of the one that is leaving.
  if (process.platform === "darwin" && relaunchHandover()) {
    heldForHandover = { op: "hold", ...hold };
    return;
  }
  send({ op: "hold", ...hold });
};

export const reportPrepared = (prepared: { lockHash?: string; head?: string }) => {
  if (!prepared.lockHash && !prepared.head) return;
  send({ op: "prepared", ...prepared });
};

export const reportFailed = (reason: string) => {
  send({ op: "failed", reason: reason.slice(0, 4_000) });
};

// Connects if it hasn't yet (an exit before main got that far) and resolves once the line is
// written, or after 2 s.
const sendNow = (message: Record<string, unknown>): Promise<void> => {
  connectLauncher();
  const socket = channel;
  if (!socket || socket.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 2_000);
    socket.write(`${JSON.stringify(message)}\n`, () => {
      clearTimeout(timer);
      resolve();
    });
  });
};

/**
 * Stella can't start: tells the launcher why before it exits. Under Rune the engine exits 0 whatever
 * code main exits with, and launchers took an exit 0 before ready for a quit, so without this a
 * Stella that failed at startup vanished without a word. The launcher shows the reason (and Stella's
 * last output) with its recovery choices.
 */
export const reportStartupFailure = (reason: string): Promise<void> =>
  sendNow({ op: "failed", reason: reason.slice(0, 4_000) });

/**
 * Another Stella holds the single-instance lock. One that answered has taken this launch and shows
 * itself: this one quits, telling the launcher that this quit before ready is expected. One that
 * never answered (Rune on Windows: stuck, or left behind by an earlier run) holds this same profile,
 * so this one can't start, but nothing about this version or engine is wrong: the launcher is told
 * "profile-in-use", which it shows without going back to another version, switching engine or
 * marking this version as one it went back from. A launcher that doesn't know that answer
 * (STELLA_LAUNCHER_PROFILE_IN_USE unset) would take any failure as a broken version and roll back,
 * so it gets an expected quit instead.
 */
export const quitAsSecondInstance = async () => {
  const holder = (app as { singleInstanceHolder?: "answered" | "silent" | null }).singleInstanceHolder;
  if (holder === "silent") {
    console.error("[startup] another Stella holds the single-instance lock and doesn't answer");
    if (process.env.STELLA_LAUNCHER_PROFILE_IN_USE === "1") {
      await sendNow({
        op: "profile-in-use",
        reason: "Another copy of Stella is still running on this computer and isn't responding. Restarting the computer ends it.",
      });
      app.exit(1);
      return;
    }
    await sendNow({ op: "exiting", code: 0, expected: true });
    app.exit(0);
    return;
  }
  console.log("[startup] Stella is already running; handed this launch to it");
  await sendNow({ op: "exiting", code: 0, expected: true });
  app.quit();
};

const requestSignature = (op: "sign" | "sign-commit", commit: string): Promise<void> => {
  const id = nextSignId++;
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingSigns.delete(id);
      reject(new Error("The launcher did not answer the signing request."));
    }, SIGN_TIMEOUT_MS);
    timer.unref?.();
    pendingSigns.set(id, { resolve, reject, timer });
    if (!send({ op, id, commit })) {
      clearTimeout(timer);
      pendingSigns.delete(id);
      reject(new Error("The launcher channel is closed."));
    }
  });
};

export const signHead = async (cwd: string): Promise<void> => {
  if (!isLauncherPresent()) return;
  await requestSignature("sign", await git(cwd, ["rev-parse", "HEAD"]));
};

/**
 * Before a move of the checkout onto `commit` (app-source moveHead): the launcher signs it first, so HEAD is signed
 * the moment the move lands, and a move cut short runs between two signed versions, which the launcher settles at
 * its next start before it looks for changes made outside Stella. Only launchers that announce it
 * (STELLA_LAUNCHER_SIGN_COMMIT) know the request; under older ones the move is signed after it lands, as before.
 */
export const signCommit = async (_cwd: string, commit: string): Promise<void> => {
  if (!isLauncherPresent() || process.env.STELLA_LAUNCHER_SIGN_COMMIT !== "1") return;
  await requestSignature("sign-commit", commit);
};

export const assertHeadSigned = async (cwd: string): Promise<void> => {
  if (!isLauncherPresent()) return;
  const encodedKey = process.env.STELLA_LAUNCHER_PUBKEY?.trim();
  if (!encodedKey) {
    throw new Error("The launcher did not provide its signing key.");
  }
  const [tree, note] = await Promise.all([
    git(cwd, ["rev-parse", "HEAD^{tree}"]),
    gitRaw(cwd, ["notes", "--ref", SIGNED_NOTES_REF, "show", "HEAD"]),
  ]);
  const unsigned = new Error(
    "This version of Stella was changed outside of Stella's updates, so Stella won't build on it.",
  );
  if (note.code !== 0) throw unsigned;
  const key = createPublicKey({
    key: Buffer.from(encodedKey, "base64"),
    format: "der",
    type: "spki",
  });
  const valid = verifySignature(
    "sha256",
    Buffer.from(`stella-tree-v1\n${tree}\n`),
    key,
    Buffer.from(note.stdout.trim(), "base64"),
  );
  if (!valid) throw unsigned;
};

const relaunchHandover = (): StagedLauncher | null => {
  if (!isLauncherPresent()) return null;
  if (!handover || Date.now() - handover.at > HANDOVER_LOOKUP_FRESH_MS) {
    handover = { plan: findStagedLauncher(appDir), at: Date.now() };
  }
  return handover.plan;
};

export const relaunchApp = () => {
  relaunching = true;
  if (isLauncherPresent()) {
    relaunchRequested = true;
    relaunchHandover();
    app.quit();
    return;
  }
  app.relaunch();
  app.quit();
};

export const isRelaunching = () => relaunching;

/** A relaunch onto a launcher that may start the other engine leaves the runtime to quit with Stella. */
export const relaunchKeepsRuntime = () => !(handover?.plan?.mayChangeEngine ?? false);

/**
 * At start: Stella runs under a launcher too old to move onto the newer one staged beside it (it was
 * started by a handover or a crash restart, or something else staged it). The staged launcher takes
 * over now, before any window shows; the caller exits with 0.
 */
export const handOverToStagedLauncherAtStart = (): boolean => {
  if (!isLauncherPresent()) return false;
  const plan = findStagedLauncher(appDir);
  if (!plan || !startStagedLauncher(plan)) return false;
  send({ op: "exiting", code: 0, expected: true });
  return true;
};

export const launcherExitCode = () => {
  let code =
    relaunchRequested && isLauncherPresent() ? LAUNCHER_RELAUNCH_EXIT_CODE : 0;
  if (code === LAUNCHER_RELAUNCH_EXIT_CODE) {
    const plan = relaunchHandover();
    // Exit 0 is "Stella quit" to every launcher: it exits without a window instead of
    // starting Stella again, and the staged launcher takes over once it has.
    if (plan && startStagedLauncher(plan, { hold: heldForHandover })) code = 0;
    else if (heldForHandover) send(heldForHandover);
  }
  send({ op: "exiting", code });
  return code;
};
