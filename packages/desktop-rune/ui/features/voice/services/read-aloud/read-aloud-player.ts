// desktop-ui's read-aloud player (WebAudio decode, MediaSource streaming of audio/mpeg) runs in the
// media page; a streamed response's body is pulled from here chunk by chunk as the page reads it.
// On Linux a stream plays through the engine's own player instead: WebKitGTK's MediaSource says it
// takes audio/mpeg but can't parse raw MP3 ("Unsupported track codec"), so the page could only play
// a reply once all of it had arrived.

import type { PlayOptions } from "../../../../../host/media/page/dom/features/voice/services/read-aloud/read-aloud-player";
import type { AudioStreamPlayback } from "../../../../../host/platform/audio-player";
import { mediaPage, useMediaPage } from "../../../../host/media-client";
import { bytesToBase64 } from "../../../../host/base64";

export * from "../../../../../host/media/page/dom/features/voice/services/read-aloud/read-aloud-player";

let pagePlaying = false;
let publishedPlaying = false;
const holds = new Map<number, () => void>();
let nextPlayback = 0;
const endedCallbacks = new Map<number, () => void>();
const playingListeners = new Set<() => void>();
let listening = false;

/** The stream the engine plays (Linux), with the reader feeding it. */
let engineStream: { playback: AudioStreamPlayback; stop: () => void } | null = null;

const publish = () => {
  const playing = pagePlaying || engineStream !== null;
  if (playing === publishedPlaying) return;
  publishedPlaying = playing;
  for (const listener of playingListeners) listener();
};

const setPagePlaying = (playing: boolean) => {
  pagePlaying = playing;
  publish();
};

const listen = () => {
  const media = mediaPage();
  if (!media || listening) return;
  listening = true;
  media.onFunctionEvent((name, args) => {
    if (name === "readAloudPlaying") setPagePlaying(Boolean(args[0]));
    else if (name === "readAloudEnded") {
      const id = Number(args[0]);
      const onEnded = endedCallbacks.get(id);
      endedCallbacks.delete(id);
      releaseHold(id);
      onEnded?.();
    } else if (name === "pageClosed") {
      listening = false;
      releaseHolds();
      setPagePlaying(false);
      const callbacks = [...endedCallbacks.values()];
      endedCallbacks.clear();
      for (const onEnded of callbacks) onEnded();
    }
  });
};

const releaseHold = (id: number) => {
  holds.get(id)?.();
  holds.delete(id);
};

const releaseHolds = () => {
  for (const id of [...holds.keys()]) releaseHold(id);
};

const stopEngineStream = () => {
  const stream = engineStream;
  engineStream = null;
  stream?.stop();
  publish();
};

const stopPage = () => {
  const media = mediaPage();
  if (media?.running && (holds.size > 0 || pagePlaying)) void media.invoke("stopReadAloud").catch(() => undefined);
  releaseHolds();
  setPagePlaying(false);
};

/** The page, held for this playback; a new playback stops the one before, as in the page. */
const start = async (options: PlayOptions) => {
  const { media, release } = await useMediaPage();
  listen();
  stopEngineStream();
  releaseHolds();
  const id = ++nextPlayback;
  holds.set(id, release);
  if (options.onEnded) endedCallbacks.set(id, options.onEnded);
  return { media, id };
};

export async function playReadAloud(encoded: ArrayBuffer, options: PlayOptions = {}): Promise<void> {
  const { media, id } = await start(options);
  try {
    await media.invoke("playReadAloud", [bytesToBase64(new Uint8Array(encoded)), id]);
  } catch (error) {
    endedCallbacks.delete(id);
    releaseHold(id);
    throw error;
  }
}

const enginePlaysStreams = () => process.platform === "linux" && typeof globalThis.stella?.host?.playAudioStream === "function";

export function canStreamReadAloud(): boolean {
  if (enginePlaysStreams()) return true;
  const media = mediaPage();
  return Boolean(media) && (media!.caps?.mpegStream ?? true);
}

/**
 * Plays `body` through the engine as it arrives; resolves once sound starts ("playing"), when another
 * playback or a stop replaced it first ("stopped"), or "failed" when this engine can't stream or the
 * bytes didn't start playing (nothing is left playing then).
 */
async function playOnEngine(body: ReadableStream<Uint8Array>, options: PlayOptions): Promise<"playing" | "stopped" | "failed"> {
  const playback = globalThis.stella?.host?.playAudioStream({ volume: 1, deviceId: null, format: "mp3" }) ?? null;
  if (!playback) {
    void body.cancel().catch(() => undefined);
    return "failed";
  }
  stopPage();
  stopEngineStream();
  const reader = body.getReader();
  let stopped = false;
  const stream = {
    playback,
    stop: () => {
      stopped = true;
      void reader.cancel().catch(() => undefined);
      playback.stop();
    },
  };
  engineStream = stream;
  publish();
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || stopped) break;
        if (value?.length && !(await playback.write(value))) break;
      }
    } catch {
      // The response broke off: it plays what arrived.
    }
    if (!stopped) playback.end();
  })();
  void playback.finished.then((end) => {
    if (engineStream !== stream) return;
    engineStream = null;
    publish();
    if (end !== "stopped") options.onEnded?.();
  });
  if (await playback.playing) return "playing";
  if (stopped) return "stopped";
  if (engineStream === stream) stopEngineStream();
  else stream.stop();
  return "failed";
}

/** Plays a streamed read-aloud response; it never needs the text synthesized again, even when streaming fails. */
export async function playReadAloudStream(response: Response, options: PlayOptions = {}): Promise<void> {
  if (!canStreamReadAloud()) {
    throw new Error("read-aloud streaming is not supported");
  }
  const body = response.body;
  if (!body) {
    throw new Error("read-aloud stream response has no body");
  }
  // The audio is paid for once it streams: keep a copy, so a player that can't take the stream plays the bytes
  // already received instead of asking the server to synthesize (and charge for) the same text again.
  const [live, kept] = body.tee();
  if (enginePlaysStreams()) {
    const outcome = await playOnEngine(live, options);
    if (outcome !== "failed") {
      void kept.cancel().catch(() => undefined);
      return;
    }
    console.warn("[read-aloud] the engine could not play the stream; playing the audio already received");
    await playReadAloud(await new Response(kept).arrayBuffer(), options);
    return;
  }
  const { media, id } = await start(options);
  try {
    await media.invoke("playReadAloudStream", [media.openStream(live), id]);
  } catch (error) {
    endedCallbacks.delete(id);
    releaseHold(id);
    console.warn("[read-aloud] streamed playback failed, playing the audio already received:", error);
    await playReadAloud(await new Response(kept).arrayBuffer(), options);
    return;
  }
  void kept.cancel().catch(() => undefined);
}

export function stopReadAloud(): void {
  stopEngineStream();
  stopPage();
}

export function isReadAloudPlaying(): boolean {
  return publishedPlaying;
}

export function subscribeReadAloudPlaying(listener: () => void): () => void {
  playingListeners.add(listener);
  return () => playingListeners.delete(listener);
}
