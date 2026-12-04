// Dictation on this computer for Linux and Windows: Stella's own Phonon-2.5 model, run by the Rune
// engine (engine/src/dictation.rs, feature `local-dictation`). It stands where macOS has Apple's
// speech (on-device-dictation.ts), with the same calls, so the UI's `on-device` route drives both.
//
// The model (~156 MB, local-dictation-model.ts) downloads in the background after launch. A
// dictation started before it's here records as usual; its audio waits here and is transcribed once
// the model has arrived. The model sits in the engine's memory (~500 MB) only while it's in use:
// it loads when the pointer is on the microphone or a dictation starts (well under a second), and
// unloads IDLE_UNLOAD_MS after the last dictation, so an idle Stella holds none of it.
//
// The engine runs one session at a time, so sessions take turns (`turn`): a dictation sent while the
// model was still downloading keeps its place and is transcribed before the next one, which holds its
// audio until then.

import type {
  OnDeviceDictationStatus,
  OnDeviceTranscript,
} from "@stella/contracts/desktop/desktop-types";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { engine } from "../../host/platform/engine.ts";
import { PHONON_MODEL, PhononModel, type ModelState } from "./local-dictation-model.js";

const IDLE_UNLOAD_MS = 3 * 60_000;
const FINISH_TIMEOUT_MS = 120_000;
/** How long a dictation's transcript may wait for the model to download. */
const SETUP_WAIT_MS = 15 * 60_000;
/** Audio held while the model is on its way: 15 minutes of 16 kHz s16le. */
const MAX_HELD_BYTES = 15 * 60 * 32_000;

/** Phonon-2.5 (Parakeet-TDT 0.6B v3) speaks these 25 European languages. */
const LANGUAGES = new Set([
  "bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it", "lv", "lt", "mt",
  "pl", "pt", "ro", "sk", "sl", "es", "sv", "ru", "uk",
]);

const languageOf = (tag: string): string => tag.split(/[-_]/)[0]?.toLowerCase() ?? "";

export const engineHasLocalDictation = (): boolean =>
  process.platform !== "darwin" &&
  (process.env.STELLA_RUNE_ENGINE_FEATURES ?? "").split(/[\s,]+/).includes("local-dictation");

class LocalDictationError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

type Session = {
  id: string;
  owner: number;
  gen: number;
  /** Audio not yet handed to the engine (base64), in order. */
  held: string[];
  heldBytes: number;
  /** `dictation.start` is on its way to the engine: a cancel from now on must reach the engine too. */
  startIssued: boolean;
  /** The engine has the session and everything held: new audio goes straight there. */
  live: boolean;
  /** The person stopped talking (finish called): a newer dictation no longer replaces it. */
  closed: boolean;
  failure: Error | null;
  opened: Promise<void>;
  /** Lets the next session take the engine. */
  release: () => void;
};

const toBase64 = (pcm: ArrayBuffer | Uint8Array): string => {
  const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
};

const words = (list: Array<{ word: string; startS: number; endS: number }> | undefined) =>
  (list ?? []).map((word) => ({ w: word.word, s: word.startS, e: word.endS }));

const withTimeout = <T>(work: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LocalDictationError(message, "timeout")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
};

const notRunning = () => new LocalDictationError("Stella's engine isn't running.", "engine");

export class LocalDictation {
  private readonly model = new PhononModel();
  private readonly sessions = new Map<string, Session>();
  private nextGen = Math.floor(Date.now() / 1000) % 1_000_000;
  /** Resolves when the engine is free for the next session. */
  private turn: Promise<void> = Promise.resolve();
  /** The model path the engine holds, as far as this host knows. */
  private loaded: string | null = null;
  private loading: Promise<void> | null = null;
  /** Transcriptions of whole recordings (`transcribeWav`) running now: they keep the model loaded too. */
  private busy = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    if (!engineHasLocalDictation()) return;
    this.model.scheduleBackground();
    // A host generation before this one may have left the model loaded (or a session open) in the
    // engine, which outlives it: adopt it, so it unloads on this one's idle timer.
    void engine()
      ?.dictation.status()
      .then((status) => {
        if (status.activeSession && typeof status.sessionGen === "number" && this.sessions.size === 0) {
          void engine()?.dictation.cancel(status.sessionGen).catch(() => undefined);
        }
        if (status.loaded && status.modelPath && !this.loaded && !this.loading) {
          this.loaded = status.modelPath;
          this.touch();
        }
      })
      .catch(() => undefined);
  }

  status(locales: readonly string[]): Promise<OnDeviceDictationStatus> {
    if (!engineHasLocalDictation() || !engine()) {
      return Promise.resolve({ available: false, reason: "platform", locales: [] });
    }
    const spoken = locales.length === 0 ? "en" : locales.find((tag) => LANGUAGES.has(languageOf(tag)));
    if (!spoken) return Promise.resolve({ available: false, reason: "unsupported", locales: [...LANGUAGES] });
    const state = this.model.current();
    if (state.phase !== "ready") this.model.scheduleBackground();
    return Promise.resolve({
      available: true,
      engine: "phonon",
      locale: spoken,
      locales: [...LANGUAGES],
      ...(state.phase === "ready" ? {} : { setup: setupOf(state) }),
    });
  }

  invalidate(): void {}

  /** Someone is about to dictate (the pointer is on the microphone): load the model now, or fetch it first. */
  warm(): void {
    if (!engineHasLocalDictation() || !engine()) return;
    const state = this.model.current();
    if (state.phase !== "ready") {
      void this.model.ensure().catch(() => undefined);
      return;
    }
    void this.load(state.path)
      .then(() => this.touch())
      .catch(() => undefined);
  }

  start(owner: number, sessionId: string, _locales: readonly string[]): void {
    if (!engineHasLocalDictation() || !engine()) {
      throw new LocalDictationError("Dictation on this computer needs a newer Stella engine.", "unsupported");
    }
    this.cancel(sessionId);
    // A dictation still recording is abandoned by a new one; one already stopped keeps its turn.
    for (const [id, other] of this.sessions) if (!other.closed) this.cancel(id);
    this.clearIdle();
    let release: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session: Session = {
      id: sessionId,
      owner,
      gen: (this.nextGen += 1),
      held: [],
      heldBytes: 0,
      startIssued: false,
      live: false,
      closed: false,
      failure: null,
      opened: Promise.resolve(),
      release,
    };
    const previous = this.turn;
    this.turn = previous.then(() => done);
    session.opened = previous
      .then(() => this.open(session))
      .catch((error: Error) => {
        session.failure = error;
      });
    this.sessions.set(sessionId, session);
  }

  push(owner: number, sessionId: string, pcm: ArrayBuffer | Uint8Array): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.owner !== owner || session.closed) return;
    if (pcm.byteLength === 0) return;
    const chunk = toBase64(pcm);
    if (session.live) {
      engine()?.dictation.push(session.gen, chunk);
      return;
    }
    if (session.heldBytes + pcm.byteLength > MAX_HELD_BYTES) return;
    session.held.push(chunk);
    session.heldBytes += pcm.byteLength;
  }

  async finish(owner: number, sessionId: string): Promise<OnDeviceTranscript> {
    const session = this.sessions.get(sessionId);
    if (!session || session.owner !== owner) {
      throw new LocalDictationError("Dictation ended before it was transcribed.", "missing-session");
    }
    session.closed = true;
    try {
      await withTimeout(session.opened, SETUP_WAIT_MS, "Dictation on this computer took too long to get ready.");
      if (session.failure) throw session.failure;
      if (this.sessions.get(sessionId) !== session) throw new LocalDictationError("Dictation was cancelled.", "cancelled");
      const api = engine();
      if (!api) throw notRunning();
      const result = await withTimeout(api.dictation.finish(session.gen), FINISH_TIMEOUT_MS, "Dictation on this computer took too long.");
      return { text: (result.text ?? "").trim(), words: words(result.words) };
    } catch (error) {
      // Whatever failed, the engine must not keep this session open in front of the next one.
      if (session.startIssued) void engine()?.dictation.cancel(session.gen).catch(() => undefined);
      throw error;
    } finally {
      this.forget(session);
    }
  }

  cancel(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.closed = true;
    session.held = [];
    session.heldBytes = 0;
    // The engine keeps the order it's sent things in: this cancel lands before any later session's start.
    if (session.startIssued) void engine()?.dictation.cancel(session.gen).catch(() => undefined);
    this.forget(session);
  }

  cancelOwnedBy(owner: number): void {
    for (const [id, session] of this.sessions) {
      if (session.owner === owner) this.cancel(id);
    }
  }

  async transcribeWav(wav: ArrayBuffer | Uint8Array, _locales: readonly string[]): Promise<OnDeviceTranscript> {
    if (!engineHasLocalDictation() || !engine()) {
      throw new LocalDictationError("Dictation on this computer needs a newer Stella engine.", "unsupported");
    }
    const bytes = wav instanceof Uint8Array ? wav : new Uint8Array(wav);
    this.busy += 1;
    this.clearIdle();
    // The engine reads the recording from a private file: a long one is more than its message queue takes.
    const file = path.join(os.tmpdir(), `stella-dictation-${randomUUID()}.wav`);
    try {
      await fs.writeFile(file, bytes, { mode: 0o600 });
      const model = await withTimeout(this.model.ensure(), SETUP_WAIT_MS, "Dictation on this computer took too long to get ready.");
      await this.load(model);
      const api = engine();
      if (!api) throw notRunning();
      const result = await withTimeout(api.dictation.transcribe(file), FINISH_TIMEOUT_MS * 4, "Dictation on this computer took too long.");
      return { text: (result.text ?? "").trim(), words: words(result.words) };
    } finally {
      await fs.rm(file, { force: true }).catch(() => undefined);
      this.busy -= 1;
      this.touch();
    }
  }

  /** Cancels what's open and stops the download, waiting until it has let go of its files. */
  async dispose(): Promise<void> {
    for (const id of [...this.sessions.keys()]) this.cancel(id);
    this.clearIdle();
    await this.model.dispose();
  }

  private forget(session: Session): void {
    if (this.sessions.get(session.id) === session) this.sessions.delete(session.id);
    session.release();
    this.touch();
  }

  /** Runs when it's this session's turn: the model, the engine session, then the audio held so far. */
  private async open(session: Session): Promise<void> {
    const current = () => this.sessions.get(session.id) === session;
    if (!current()) return;
    const file = await this.model.ensure();
    if (!current()) return;
    await this.load(file);
    if (!current()) return;
    const api = engine();
    if (!api) throw notRunning();
    session.startIssued = true;
    await api.dictation.start(session.gen);
    // Cancelled while the start was on its way: its cancel went out before or after the start; send one
    // more after it, so the engine never keeps this session.
    if (!current()) {
      void api.dictation.cancel(session.gen).catch(() => undefined);
      return;
    }
    // Each held chunk is answered before the next goes, so a long backlog never overruns the engine's
    // queue; audio arriving meanwhile joins the end of it.
    while (current() && session.held.length > 0) {
      const chunk = session.held.shift()!;
      session.heldBytes = Math.max(0, session.heldBytes - Math.floor((chunk.length * 3) / 4));
      await api.dictation.pushAcked(session.gen, chunk);
    }
    if (current()) session.live = true;
  }

  private load(file: string): Promise<void> {
    if (this.loaded === file) return Promise.resolve();
    if (this.loading) return this.loading;
    const api = engine();
    if (!api) return Promise.reject(notRunning());
    const started = Date.now();
    const loading = api.dictation
      .load(file)
      .then((result) => {
        this.loaded = file;
        console.error(`[local-dictation] model loaded in ${Date.now() - started} ms (${result.tier}, ${result.threads} threads)`);
      })
      .finally(() => {
        if (this.loading === loading) this.loading = null;
      });
    this.loading = loading;
    return loading;
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  /** Unloads the model once nothing has used it for IDLE_UNLOAD_MS. */
  private touch(): void {
    this.clearIdle();
    if (this.sessions.size > 0 || this.busy > 0) return;
    if (!this.loaded && !this.loading) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.sessions.size > 0 || this.busy > 0 || this.loading) {
        this.touch();
        return;
      }
      if (!this.loaded) return;
      this.loaded = null;
      console.error("[local-dictation] model unloaded after idle");
      void engine()?.dictation.unload().catch(() => undefined);
    }, IDLE_UNLOAD_MS);
    this.idleTimer.unref?.();
  }
}

const setupOf = (state: ModelState) => {
  switch (state.phase) {
    case "downloading":
      return { receivedBytes: state.receivedBytes, totalBytes: state.totalBytes };
    case "failed":
      return { receivedBytes: state.receivedBytes, totalBytes: state.totalBytes, error: state.error };
    default:
      return { receivedBytes: 0, totalBytes: PHONON_MODEL.bytes };
  }
};
