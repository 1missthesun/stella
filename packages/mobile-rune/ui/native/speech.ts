/// <reference path="../../js/natives.d.ts" />
// Replies read aloud, as packages/mobile's read-aloud (1.0.49) did for the car: the backend makes
// the voice as a stream (`tts.prepare` gives an HLS playlist that grows as it's made), and the app
// plays it (ios/StellaRune/Speech.swift, AVPlayer), out of sight and through a car's speakers.
// Speech can be prepared ahead (`prepareSpeech`) so the next part of a reply starts at once.

import { steadyNow } from "@stella/contracts/server-clock";
import { VOICE_TTS_STREAM_CANCEL_PATH } from "@stella/contracts/backend/voice";
import { REQUEST_BUDGET_MS, withDeadline } from "@stella/contracts/request-deadline";
import { hasAiConsent } from "@/global/ai-consent/ai-consent-gate";
import { getAuthToken } from "@/global/auth/services/auth-token";
import { backendClient, backendUrl } from "@/platform/backend/backend-client";
import { stripMarkdownForTts } from "@/features/voice/services/read-aloud/markdown-strip";
import { onPhoneEvent, phonePost } from "./app";

const PLAYLIST_READY_TIMEOUT_MS = 20_000;
const PLAYLIST_READY_POLL_MS = 250;

export type SpeechStatus = "loading" | "playing";
export type SpeechState = { key: string; status: SpeechStatus } | null;

type Stream = { ticket: string; url: string };
type TtsEvent = { key: string; kind: "playing" | "ended" | "stopped" | "failed"; message?: string };

let state: SpeechState = null;
let generation = 0;
let ticket: string | null = null;
let settle: (() => void) | null = null;
const listeners = new Set<() => void>();
let listening = false;

const setState = (next: SpeechState) => {
  if (next === state || (next && state && next.key === state.key && next.status === state.status)) return;
  state = next;
  for (const listener of listeners) listener();
};

const listen = () => {
  if (listening) return;
  listening = true;
  onPhoneEvent<TtsEvent>("tts", (e) => {
    if (!state || e.key !== state.key) return;
    if (e.kind === "playing") {
      setState({ key: e.key, status: "playing" });
      return;
    }
    if (e.kind === "failed") console.warn(`[speech] playback failed: ${e.message ?? ""}`);
    ticket = null;
    setState(null);
    settle?.();
    settle = null;
  });
};

const prepareStream = async (text: string, signal: AbortSignal): Promise<Stream> => {
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  // A reply's text goes to a speech service: only once the AI data sharing it's covered by is agreed to.
  if (!hasAiConsent()) throw new Error("Read-aloud waits for the AI data sharing agreement.");
  const prepared = await backendClient.call("tts.prepare", { text });
  return { ticket: prepared.ticket, url: `${backendUrl}${prepared.playlistPath}` };
};

/** The backend stops making a stream nobody will play. */
const cancelStream = (id: string) => {
  void (async () => {
    try {
      await withDeadline({ label: "Stopping read-aloud", timeoutMs: REQUEST_BUDGET_MS.call }, async (signal) =>
        await fetch(`${backendUrl}${VOICE_TTS_STREAM_CANCEL_PATH}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${await getAuthToken()}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ticket: id }),
          signal,
        }),
      );
    } catch {}
  })();
};

/** The playlist answers once its first part is made (until then a retryable error). */
const waitForPlaylist = async (url: string, isCurrent: () => boolean) => {
  const deadline = steadyNow() + PLAYLIST_READY_TIMEOUT_MS;
  while (isCurrent() && steadyNow() < deadline) {
    let delay = PLAYLIST_READY_POLL_MS;
    try {
      const response = await fetch(url, { headers: { "cache-control": "no-cache" } });
      if (response.ok) return;
      const body = (await response.json().catch(() => null)) as { error?: { retryable?: boolean; retryAfterMs?: number } } | null;
      if (body?.error?.retryable !== true) return;
      delay = Math.min(Math.max(body.error.retryAfterMs ?? PLAYLIST_READY_POLL_MS, PLAYLIST_READY_POLL_MS), Math.max(0, deadline - steadyNow()));
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
};

export type PreparedSpeech = { stream: Promise<Stream>; cancel: () => void; claim: () => void };

/** Starts making the voice for `text` now, to play later with `speak(…, { prepared })`. */
export function prepareSpeech(text: string): PreparedSpeech | null {
  const spoken = stripMarkdownForTts(text);
  if (!spoken) return null;
  const controller = new AbortController();
  let made: string | null = null;
  let claimed = false;
  let cancelled = false;
  const stream = prepareStream(spoken, controller.signal).then((prepared) => {
    made = prepared.ticket;
    if (cancelled) cancelStream(prepared.ticket);
    return prepared;
  });
  stream.catch(() => undefined);
  return {
    stream,
    claim: () => {
      claimed = true;
    },
    cancel: () => {
      if (claimed || cancelled) return;
      cancelled = true;
      controller.abort();
      if (made) cancelStream(made);
    },
  };
}

/**
 * Reads `text` aloud as `key`, stopping whatever was being read. Settles when it has finished,
 * was stopped or couldn't play.
 */
export async function speak(text: string, key: string, options: { prepared?: PreparedSpeech } = {}): Promise<void> {
  listen();
  stopSpeech();
  const spoken = stripMarkdownForTts(text);
  if (!spoken) return;
  const gen = ++generation;
  const isCurrent = () => gen === generation;
  setState({ key, status: "loading" });
  const controller = new AbortController();
  try {
    options.prepared?.claim();
    const stream = options.prepared ? await options.prepared.stream : await prepareStream(spoken, controller.signal);
    if (!isCurrent()) return cancelStream(stream.ticket);
    ticket = stream.ticket;
    await waitForPlaylist(stream.url, isCurrent);
    if (!isCurrent()) return;
    await new Promise<void>((resolve) => {
      settle = resolve;
      phonePost({ cmd: "tts.play", key, url: stream.url });
    });
  } catch (error) {
    if (!isCurrent()) return;
    console.warn("[speech] couldn't read aloud:", (error as Error)?.message);
    ticket = null;
    setState(null);
  }
}

export function stopSpeech(): void {
  generation += 1;
  const current = state;
  const made = ticket;
  ticket = null;
  setState(null);
  settle?.();
  settle = null;
  if (made) cancelStream(made);
  if (current) phonePost({ cmd: "tts.stop", key: current.key });
}

export const speechState = (): SpeechState => state;

export function subscribeSpeech(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
