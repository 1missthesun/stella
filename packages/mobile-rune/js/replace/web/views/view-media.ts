// The microphone and speech to text for Stella Views on the phone, in place of the browser's (web/views/view-media.ts):
// `stella.record()` captures through the app's own microphone (Mic.swift / Mic.kt, the 16 kHz mono 16-bit PCM
// dictation uses, shared with dictation one capture at a time), streamed into a WAV file in the app's scratch folder
// that the phone's <Audio> plays (a file: URL), and that `keepFile`, `saveFile`, `file.read` and `transcribe` take by its
// `$file` handle; `stella.transcribe()` goes through the chat's dictation routes. A view's recordings go when it closes.
import { RECORDING, createViewRecorders, wavHeader, type RecordingMic, type RecordingSink } from "@stella/views/recording";
import { TRANSCRIBE_DOWNLOAD_BYTES, VIEW_FILE_LIMITS, audioSourceOf, base64Size, base64ToBytes, fileContentOf, type ViewDriveClient } from "@stella/views/picked-files";
import type { ViewCapabilities } from "@stella/views/session";
import { NativeCapture, nativeMicrophoneBusy } from "../../ui/features/dictation/services/native-microphone";
import { requestAiConsent } from "../../../../ui/phone/ai-consent/ai-consent";
import type { PhoneFileStore } from "./view-files";

const TRANSCRIBE_PER_MINUTE = 20;
/** How much of a finished recording is copied at a time into its WAV file. */
const COPY_PIECE = 1024 * 1024;

const recordingsDir = () => `${__native.env.tmp}/view-recordings`;
const fileUrl = (path: string) => `file://${encodeURI(path)}`;

let swept = false;
/** Recordings a view made in an earlier run of the app: nothing names them anymore. */
function sweepOldRecordings(): void {
  if (swept) return;
  swept = true;
  const dir = recordingsDir();
  for (const name of __native.listFiles?.(dir) ?? []) __native.removeFile(`${dir}/${name}`);
}

/** The app's microphone as 16 kHz mono s16le chunks, refused while dictation holds it. */
function phoneMic(): RecordingMic {
  let capture: NativeCapture | null = null;
  return {
    async start({ audio, failed }) {
      if (nativeMicrophoneBusy()) throw new Error("Dictation is using the microphone: finish it first");
      // Throws with the app's reason: no permission ("Turn it on in Settings › Stella"), no input, or it couldn't open.
      capture = await NativeCapture.open("view-recording", {
        onAudio: (pcm) => audio(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)),
        onFailed: (message) => failed(message),
      });
      if (!capture) throw new Error("Another recording took the microphone");
    },
    async stop() {
      const open = capture;
      capture = null;
      // Waits for what the microphone heard before the stop (Mic.swift hands it over within 250 ms), then lets it go.
      await open?.drain();
    },
  };
}

/** A recording written as it comes into a scratch file, made a WAV file (header, then the audio) when it ends. */
function fileSink(store: PhoneFileStore, viewId: string, made: (path: string) => void): RecordingSink {
  const dir = recordingsDir();
  const base = `${dir}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const raw = `${base}.pcm`;
  if (!__native.writeFile(raw, new Uint8Array(0))) throw new Error("The recording couldn't be started: this phone's storage refused it");
  let open = true;
  const drop = () => {
    open = false;
    __native.removeFile(raw);
  };
  return {
    write(chunk) {
      if (open && !__native.appendFile(raw, chunk)) throw new Error("this phone's storage is full");
    },
    async finish({ bytes, seconds, name }) {
      const path = `${base}.wav`;
      try {
        if (!__native.writeFile(path, wavHeader(bytes))) throw new Error("The recording couldn't be saved on this phone");
        for (let at = 0; at < bytes; at += COPY_PIECE) {
          const piece = __native.readFileRange(raw, at, Math.min(COPY_PIECE, bytes - at));
          if (!piece || !__native.appendFile(path, piece)) {
            __native.removeFile(path);
            throw new Error("The recording couldn't be saved: this phone's storage is full");
          }
        }
      } finally {
        drop();
      }
      made(path);
      const size = bytes + 44;
      const id = store.held.hold(viewId, { path, name, type: "audio/wav", size });
      return { id, name, type: "audio/wav", size, duration: seconds, src: fileUrl(path) };
    },
    discard: drop,
  };
}

/** The audio of a 16-bit PCM WAV file as 16 kHz mono, or null when it's another kind of audio. */
function wav16k(bytes: Uint8Array): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!);
  if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let format = 0;
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let data: { at: number; length: number } | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at);
    const length = view.getUint32(at + 4, true);
    if (id === "fmt " && at + 24 <= bytes.length) {
      format = view.getUint16(at + 8, true);
      channels = view.getUint16(at + 10, true);
      rate = view.getUint32(at + 12, true);
      bits = view.getUint16(at + 22, true);
    } else if (id === "data") {
      data = { at: at + 8, length: Math.min(length, bytes.length - at - 8) };
      break;
    }
    at += 8 + length + (length % 2);
  }
  // PCM, or WAVE_FORMAT_EXTENSIBLE holding PCM (its sub-format isn't checked: 16-bit integer samples are read as such).
  if (!data || (format !== 1 && format !== 0xfffe) || bits !== 16 || channels < 1 || rate < 1000) return null;
  const frames = Math.floor(data.length / (2 * channels));
  if (frames / rate > RECORDING.maxSeconds) throw new Error("That audio is too long to transcribe");
  const sample = (frame: number) => {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += view.getInt16(data!.at + (frame * channels + c) * 2, true);
    return sum / channels;
  };
  if (rate === RECORDING.rate && channels === 1) {
    const out = new Uint8Array(44 + frames * 2);
    out.set(wavHeader(frames * 2), 0);
    out.set(bytes.subarray(data.at, data.at + frames * 2), 44);
    return out;
  }
  const count = Math.floor((frames * RECORDING.rate) / rate);
  const pcm = new Int16Array(count);
  const ratio = rate / RECORDING.rate;
  for (let i = 0; i < count; i++) {
    // Averages the frames each output sample covers when there are fewer of them (a simple low-pass), else the nearest.
    const from = Math.floor(i * ratio);
    const to = Math.min(frames, Math.max(from + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let f = from; f < to; f++) sum += sample(f);
    pcm[i] = Math.max(-32768, Math.min(32767, Math.round(sum / (to - from))));
  }
  const out = new Uint8Array(44 + pcm.byteLength);
  out.set(wavHeader(pcm.byteLength), 0);
  out.set(new Uint8Array(pcm.buffer), 44);
  return out;
}

/** 16 kHz mono WAV of what a view handed `transcribe`. */
async function wavFor(raw: unknown, store: PhoneFileStore, viewId: string, drive: ViewDriveClient | null): Promise<ArrayBuffer> {
  const linked = audioSourceOf(raw);
  let bytes: Uint8Array;
  if (linked) {
    let url = linked.kind === "url" ? linked.url.href : "";
    if (linked.kind === "drive") {
      if (!drive) throw new Error("transcribe reads kept files only while you're signed in to Stella");
      url = (await drive.call("drive.fileUrl", { path: linked.path })).url;
    }
    const response = await fetch(url, { credentials: "omit" }).catch(() => null);
    if (!response?.ok) throw new Error("transcribe couldn't read that audio here");
    if (Number(response.headers.get("content-length") ?? 0) > TRANSCRIBE_DOWNLOAD_BYTES) throw new Error("That audio is too long to transcribe");
    bytes = new Uint8Array(await response.arrayBuffer());
  } else {
    const content = fileContentOf(raw, "audio");
    if (content.kind === "held") {
      const file = store.held.get(viewId, content.id);
      if (file.size > TRANSCRIBE_DOWNLOAD_BYTES) throw new Error("That audio is too long to transcribe");
      const read = __native.readFile(file.path);
      if (!read) throw new Error(`${file.name} is no longer on this phone`);
      bytes = read;
    } else if (content.kind === "bytes") {
      if (base64Size(content.base64) > VIEW_FILE_LIMITS.readBytes) throw new Error(`Bytes from a view can be up to ${VIEW_FILE_LIMITS.readBytes / 1024 / 1024} MB: pass a recording or a picked file instead`);
      bytes = base64ToBytes(content.base64);
    } else throw new Error("transcribe takes a recording, a picked file, audio bytes, a kept file's src or an https link");
  }
  if (bytes.byteLength > TRANSCRIBE_DOWNLOAD_BYTES) throw new Error("That audio is too long to transcribe");
  const wav = wav16k(bytes);
  if (!wav) throw new Error("On phones, transcribe takes recordings and WAV audio for now");
  return wav.buffer.byteLength === wav.byteLength ? (wav.buffer as ArrayBuffer) : (wav.slice().buffer as ArrayBuffer);
}

export function phoneMediaCapabilities(store: PhoneFileStore, drive: () => ViewDriveClient | null = () => null): { capabilities: ViewCapabilities; closeView(viewId: string): void; stopView(viewId: string): void } {
  // The WAV files each view's recordings play from, removed when the view closes.
  const filesByView = new Map<string, string[]>();
  const recorders = createViewRecorders({
    mic: () => phoneMic(),
    sink: (viewId) => {
      sweepOldRecordings();
      return fileSink(store, viewId, (path) => filesByView.set(viewId, [...(filesByView.get(viewId) ?? []), path]));
    },
  });
  const transcribed = new Map<string, number[]>();
  return {
    capabilities: {
      ...recorders.capabilities,
      transcribe: async ([audio], context) => {
        // The audio goes to a speech-to-text service, as dictation's does: only once the person agreed to that.
        if (!(await requestAiConsent())) throw new Error("The person hasn't agreed to share data with AI services");
        const at = performance.now();
        const recent = (transcribed.get(context.viewId) ?? []).filter((t) => at - t < 60_000);
        if (recent.length >= TRANSCRIBE_PER_MINUTE) throw new Error(`transcribe is limited to ${TRANSCRIBE_PER_MINUTE} calls a minute per view`);
        transcribed.set(context.viewId, [...recent, at]);
        const wav = await wavFor(audio, store, context.viewId, drive());
        const { viewTranscript } = await import("@/views/view-transcribe");
        return await viewTranscript(wav);
      },
    },
    stopView: recorders.stopView,
    closeView(viewId) {
      recorders.closeView(viewId);
      for (const path of filesByView.get(viewId) ?? []) __native.removeFile(path);
      filesByView.delete(viewId);
    },
  };
}