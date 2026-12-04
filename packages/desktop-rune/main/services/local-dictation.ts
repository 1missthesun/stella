// Dictation on this computer for Linux and Windows: Stella's own Phonon-2.5 model, run by the Rune
// engine (engine/src/dictation.rs, feature `local-dictation`). It stands where macOS has Apple's
// speech (on-device-dictation.ts), with the same calls, so the UI's `on-device` route drives both.
//
// The model (~156 MB, local-dictation-model.ts) downloads in the background after launch. A
// dictation started before it's here records as usual; its audio waits here and is transcribed once
// the model has arrived. The model sits in the engine's memory (~500 MB) only while it's in use:
// it loads when the pointer is on the microphone or a dictation starts (well under a second), and
// unloads IDLE_UNLOAD_MS after the last dictation, so an idle Stella holds none of it.

import type {
  OnDeviceDictationStatus,
  OnDeviceTranscript,
} from "@stella/contracts/desktop/desktop-types";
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
  held: string[];
  heldBytes: number;
  started: boolean;
  closed: boolean;
  failure: Error | null;
  opened: Promise<void>;
};

const toBase64 = (pcm: ArrayBuffer | Uint8Array): string => {
  const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
};

/** The samples of a 16 kHz mono 16-bit WAV (what the UI's PcmRecording writes). */
const wavPcm = (wav: ArrayBuffer | Uint8Array): Buffer => {
  const bytes = wav instanceof Uint8Array ? wav : new Uint8Array(wav);
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new LocalDictationError("Dictation audio isn't a WAV recording.", "bad-audio");
  }
  let offset = 12;
  let format: { channels: number; rate: number; bits: number } | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") format = { channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    if (id === "data") {
      if (!format || format.channels !== 1 || format.rate !== 16_000 || format.bits !== 16) {
        throw new LocalDictationError("Dictation audio must be 16 kHz mono 16-bit.", "bad-audio");
      }
      const pcm = buf.subarray(body, Math.min(buf.length, body + size));
      return pcm.byteLength % 2 === 0 ? pcm : pcm.subarray(0, pcm.byteLength - 1);
    }
    offset = body + size + (size % 2);
  }
  throw new LocalDictationError("Dictation audio has no samples.", "bad-audio");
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

export class LocalDictation {
  private readonly model = new PhononModel();
  private readonly sessions = new Map<string, Session>();
  private nextGen = Math.floor(Date.now() / 1000) % 1_000_000;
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
    // The engine runs one session at a time: a new dictation replaces one still open.
    for (const id of [...this.sessions.keys()]) this.cancel(id);
    this.clearIdle();
    const session: Session = {
      id: sessionId,
      owner,
      gen: (this.nextGen += 1),
      held: [],
      heldBytes: 0,
      started: false,
      closed: false,
      failure: null,
      opened: Promise.resolve(),
    };
    session.opened = this.open(session).catch((error: Error) => {
      session.failure = error;
    });
    this.sessions.set(sessionId, session);
  }

  push(owner: number, sessionId: string, pcm: ArrayBuffer | Uint8Array): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.owner !== owner || session.closed) return;
    if (pcm.byteLength === 0) return;
    const chunk = toBase64(pcm);
    if (session.started) {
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
      if (this.sessions.get(sessionId) !== session) {
        throw new LocalDictationError("Dictation was cancelled.", "cancelled");
      }
      const api = engine();
      if (!api) throw new LocalDictationError("Stella's engine isn't running.", "engine");
      const result = await withTimeout(api.dictation.finish(session.gen), FINISH_TIMEOUT_MS, "Dictation on this computer took too long.");
      return { text: (result.text ?? "").trim(), words: words(result.words) };
    } finally {
      if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
      this.touch();
    }
  }

  cancel(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    session.closed = true;
    session.held = [];
    if (session.started) void engine()?.dictation.cancel(session.gen).catch(() => undefined);
    this.touch();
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
    const pcm = wavPcm(wav);
    this.busy += 1;
    this.clearIdle();
    try {
      const file = await withTimeout(this.model.ensure(), SETUP_WAIT_MS, "Dictation on this computer took too long to get ready.");
      await this.load(file);
      const api = engine();
      if (!api) throw new LocalDictationError("Stella's engine isn't running.", "engine");
      if (pcm.byteLength === 0) return { text: "", words: [] };
      const result = await withTimeout(api.dictation.transcribe(pcm.toString("base64")), FINISH_TIMEOUT_MS * 4, "Dictation on this computer took too long.");
      return { text: (result.text ?? "").trim(), words: words(result.words) };
    } finally {
      this.busy -= 1;
      this.touch();
    }
  }

  dispose(): void {
    for (const id of [...this.sessions.keys()]) this.cancel(id);
    this.clearIdle();
    this.model.dispose();
  }

  private async open(session: Session): Promise<void> {
    const file = await this.model.ensure();
    if (!this.sessions.has(session.id)) return;
    await this.load(file);
    if (!this.sessions.has(session.id)) return;
    const api = engine();
    if (!api) throw new LocalDictationError("Stella's engine isn't running.", "engine");
    await api.dictation.start(session.gen);
    if (!this.sessions.has(session.id)) {
      void api.dictation.cancel(session.gen).catch(() => undefined);
      return;
    }
    session.started = true;
    for (const chunk of session.held.splice(0)) api.dictation.push(session.gen, chunk);
    session.heldBytes = 0;
  }

  private load(file: string): Promise<void> {
    if (this.loaded === file) return Promise.resolve();
    if (this.loading) return this.loading;
    const api = engine();
    if (!api) return Promise.reject(new LocalDictationError("Stella's engine isn't running.", "engine"));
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
