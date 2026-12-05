// The microphone and speech to text for Stella Views on the desktop: `stella.record()` captures through the same
// native microphone as dictation (engine/src/mic.rs on Linux and Windows, the mic_capture helper on macOS, a test
// copy's stand-in microphone) into a WAV file of its own, and `stella.transcribe()` turns a recording or an audio
// file into text through the chat UI's dictation routes (STELLA_VIEW_TRANSCRIBE_EVENT).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RECORDING, createViewRecorders, wavHeader, type RecordingMic, type RecordingSink } from "@stella/views/recording";
import { VIEW_FILE_LIMITS, base64Size, fileContentOf } from "@stella/views/picked-files";
import type { ViewCapabilities } from "@stella/views/session";
import { MicrophoneCapture } from "../services/microphone-capture";
import { decodeWav, toMono16k } from "../../main/services/meetings/meeting-audio.js";
import { STELLA_VIEW_TRANSCRIBE_EVENT, type StellaViewTranscribeDetail, type StellaViewTranscript } from "../../ui/shared/lib/stella-view-transcribe";
import type { ViewFileStore } from "./view-files";

/** How long a microphone may take to deliver its first sound. */
const LIVE_MS = 6_000;
/** How long a stop may take to hand over the end of the audio. */
const DRAIN_MS = 3_000;
/** Recordings left from earlier runs go after this. */
const KEEP_OLD_MS = 24 * 60 * 60 * 1000;
const TRANSCRIBE_PER_MINUTE = 20;

const recordingsDir = () => join(tmpdir(), `stella-view-recordings-${typeof process.getuid === "function" ? process.getuid() : "user"}`);

/** Removes recordings an earlier run left behind (each lives only while Stella runs, unless a view kept it). */
function sweepOldRecordings(): void {
  const dir = recordingsDir();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const before = Date.now() - KEEP_OLD_MS;
  for (const name of names) {
    try {
      if (statSync(join(dir, name)).mtimeMs < before) rmSync(join(dir, name), { force: true });
    } catch {}
  }
}

/** One recording's microphone, through a MicrophoneCapture. */
function captureMic(capture: MicrophoneCapture): RecordingMic {
  const id = `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let ended: (() => void) | null = null;
  return {
    start: ({ audio, failed }) =>
      new Promise<void>((resolve, reject) => {
        let live = false;
        const timer = setTimeout(() => {
          if (live) return;
          capture.discard(id);
          reject(new Error("The microphone didn't start: check that one is connected and Stella may use it"));
        }, LIVE_MS);
        if (!capture.open(id, LIVE_MS)) {
          clearTimeout(timer);
          return reject(new Error("The microphone isn't available: it's off in Stella's settings, or Stella isn't allowed to use it"));
        }
        capture.claim(id, {
          audio: (pcm) => {
            if (!live) {
              live = true;
              clearTimeout(timer);
              resolve();
            }
            audio(new Uint8Array(pcm));
          },
          event: (event) => {
            if (event.event === "live" && !live) {
              live = true;
              clearTimeout(timer);
              resolve();
            } else if (event.event === "failed") {
              clearTimeout(timer);
              if (!live) reject(new Error(event.message || "The microphone couldn't be opened"));
              else failed(event.message || "The microphone stopped");
              ended?.();
            } else if (event.event === "ended") {
              ended?.();
            }
          },
        });
      }),
    stop: () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          capture.discard(id);
          resolve();
        }, DRAIN_MS);
        ended = () => {
          clearTimeout(timer);
          ended = null;
          resolve();
        };
        capture.close(id);
      }),
  };
}

/** A recording written straight to a WAV file, the header filled in at the end. */
function fileSink(store: ViewFileStore, viewId: string): RecordingSink {
  const dir = recordingsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}.wav`);
  const fd = openSync(path, "wx", 0o600);
  writeSync(fd, wavHeader(0));
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    closeSync(fd);
  };
  return {
    write(chunk) {
      if (!closed) writeSync(fd, chunk);
    },
    async finish({ bytes, seconds, name }) {
      writeSync(fd, wavHeader(bytes), 0, 44, 0);
      close();
      const size = bytes + 44;
      const id = store.held.hold(viewId, { path, name, type: "audio/wav", size });
      return { id, name, type: "audio/wav", size, duration: seconds, src: pathToFileURL(path).href };
    },
    discard() {
      close();
      rmSync(path, { force: true });
    },
  };
}

let ffmpeg: boolean | null = null;
const hasFfmpeg = () => (ffmpeg ??= spawnSync(process.platform === "win32" ? "where" : "sh", process.platform === "win32" ? ["ffmpeg"] : ["-c", "command -v ffmpeg"], { stdio: "ignore" }).status === 0);

/** Any audio file as 16 kHz mono PCM through ffmpeg, when the computer has it. */
function convertWithFfmpeg(input: { path?: string; bytes?: Uint8Array }): Promise<Int16Array> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-i", input.path ?? "pipe:0", "-vn", "-ac", "1", "-ar", String(RECORDING.rate), "-f", "s16le", "pipe:1"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => (err += b.toString()).length > 4000 && (err = err.slice(-4000)));
    child.on("error", (e) => reject(e));
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`That audio couldn't be read${err ? `: ${err.trim().split("\n").pop()}` : ""}`));
      const all = Buffer.concat(out);
      resolve(new Int16Array(all.buffer, all.byteOffset, Math.floor(all.byteLength / 2)).slice());
    });
    if (input.bytes) child.stdin.end(Buffer.from(input.bytes));
    else child.stdin.end();
  });
}

/** 16 kHz mono 16-bit WAV bytes of what a view handed `transcribe`. */
async function wavFor(raw: unknown, store: ViewFileStore, viewId: string): Promise<ArrayBuffer> {
  const content = fileContentOf(raw, "audio");
  let bytes: Uint8Array;
  let path: string | undefined;
  if (content.kind === "held") {
    path = store.held.get(viewId, content.id).path;
    const size = statSync(path).size;
    const isWav = (() => {
      const head = Buffer.alloc(12);
      const fd = openSync(path!, "r");
      try {
        readSync(fd, head, 0, 12, 0);
      } finally {
        closeSync(fd);
      }
      return head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WAVE";
    })();
    if (!isWav) {
      if (!hasFfmpeg()) throw new Error("transcribe reads WAV audio and recordings here; this computer can't convert other kinds (installing ffmpeg would let it)");
      const pcm = await convertWithFfmpeg({ path });
      return wavOf(pcm);
    }
    if (size > 1024 * 1024 * 1024) throw new Error("That audio is too long to transcribe");
    bytes = readFileSync(path);
  } else if (content.kind === "bytes") {
    if (base64Size(content.base64) > VIEW_FILE_LIMITS.readBytes) throw new Error(`Bytes from a view can be up to ${VIEW_FILE_LIMITS.readBytes / 1024 / 1024} MB: pass a recording or a picked file instead`);
    bytes = Buffer.from(content.base64, "base64");
  } else throw new Error("transcribe takes a recording, a picked file or audio bytes");
  const decoded = decodeWav(bytes);
  if (decoded) return wavOf(toMono16k(decoded));
  if (!hasFfmpeg()) throw new Error("transcribe reads WAV audio and recordings here; this computer can't convert other kinds (installing ffmpeg would let it)");
  return wavOf(await convertWithFfmpeg({ bytes }));
}

const wavOf = (pcm: Int16Array): ArrayBuffer => {
  const out = new Uint8Array(44 + pcm.byteLength);
  out.set(wavHeader(pcm.byteLength), 0);
  out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44);
  return out.buffer;
};

/** Hands the WAV to the chat UI's dictation (ViewsAccountBridge), the same routes the composer uses. */
function transcribeInUi(wav: ArrayBuffer): Promise<StellaViewTranscript> {
  const target = (globalThis as { window?: EventTarget }).window;
  if (!target) return Promise.reject(new Error("transcribe needs Stella's window, which isn't running here"));
  return new Promise((resolve, reject) => {
    let answered = false;
    const detail: StellaViewTranscribeDetail = {
      wav,
      resolve: (t) => {
        answered = true;
        resolve(t);
      },
      reject: (e) => {
        answered = true;
        reject(e);
      },
    };
    target.dispatchEvent(new CustomEvent(STELLA_VIEW_TRANSCRIBE_EVENT, { detail }));
    // Nobody listening answers at once: the bridge takes it synchronously.
    queueMicrotask(() => {
      if (!answered && !detail.taken) reject(new Error("Stella's dictation isn't ready yet: try again in a moment"));
    });
  });
}

export function viewMediaCapabilities(store: ViewFileStore): { capabilities: ViewCapabilities; closeView(viewId: string): void } {
  sweepOldRecordings();
  // Its own capture: it shares the device with dictation (one capture at a time on the engine's microphone; a
  // new one ends the other with a message).
  const capture = new MicrophoneCapture(() => true);
  const recorders = createViewRecorders({
    mic: () => captureMic(capture),
    sink: (viewId) => fileSink(store, viewId),
  });
  const transcribed = new Map<string, number[]>();
  return {
    capabilities: {
      ...recorders.capabilities,
      transcribe: async ([audio], context) => {
        const at = performance.now();
        const recent = (transcribed.get(context.viewId) ?? []).filter((t) => at - t < 60_000);
        if (recent.length >= TRANSCRIBE_PER_MINUTE) throw new Error(`transcribe is limited to ${TRANSCRIBE_PER_MINUTE} calls a minute per view`);
        transcribed.set(context.viewId, [...recent, at]);
        return await transcribeInUi(await wavFor(audio, store, context.viewId));
      },
    },
    closeView: recorders.closeView,
  };
}
