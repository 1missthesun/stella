import { useSyncExternalStore } from "react";
import { BackendRequestError } from "@stella/contracts/backend/client";
import { STELLA_MEDIA_MODELS } from "@stella/contracts/media-models";
import { backendClient } from "@/platform/backend/backend-client";
import { readLocalOwnerMode } from "@/platform/backend/backend-client";
import { uiState } from "@/platform/ui-state";
import { getAuthSessionSnapshot, subscribeAuthSession } from "@/global/auth/services/auth-session";
import { isConnectedAccountSession } from "@/global/auth/hooks/use-auth-session-state";
import { extractOutput } from "@/app/media/media-output";
import { analyzeSong, type MusicEnvelope } from "./envelope";
import { isMusicGenre, musicPrompt, type MusicGenre } from "./genres";

/**
 * The Music app's player: pick a genre and it keeps songs coming. While one plays, the next is
 * already being made, so the music flows; a new genre or steer makes a fresh next song and plays it
 * as soon as it's ready. Songs come from Stella's music model (BlueMetal) through `media.generate`,
 * are kept on this computer (`window.desktop.music.cache`) and analysed for the visuals.
 *
 * State lives here, outside the component, so it outlasts remounts and hot reloads.
 */

export type MusicSong = {
  /** The media job's id. */
  id: string;
  genre: MusicGenre;
  steer: string;
  state: "making" | "ready" | "failed";
  /** What the player loads: the local copy, else the song's link. */
  src?: string;
  duration?: number;
  envelope?: MusicEnvelope | null;
};

export type MusicProblem =
  | { kind: "sign-in" }
  | { kind: "plan" }
  | { kind: "limit"; message: string }
  | { kind: "failed" };

export type MusicState = {
  genre: MusicGenre | null;
  steer: string;
  current: MusicSong | null;
  next: MusicSong | null;
  /** The user wants the current song playing. */
  playing: boolean;
  /** Play the next song the moment it's ready (a new genre or steer, a skip, or the current one ended). */
  advanceWhenReady: boolean;
  problem: MusicProblem | null;
  recent: MusicSong[];
};

const GENRE_KEY = "stella.music.genre";
const STEER_KEY = "stella.music.steer";
const RECENT_MAX = 12;
const MAKE_ATTEMPTS = 3;

const savedGenre = uiState.getItem(GENRE_KEY);

let state: MusicState = {
  genre: isMusicGenre(savedGenre) ? savedGenre : null,
  steer: uiState.getItem(STEER_KEY) ?? "",
  current: null,
  next: null,
  playing: false,
  advanceWhenReady: false,
  problem: null,
  recent: [],
};

const listeners = new Set<() => void>();
const set = (patch: Partial<MusicState>) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useMusic = (): MusicState => useSyncExternalStore(subscribe, () => state);
export const readMusic = (): MusicState => state;

const signedIn = (): boolean => !readLocalOwnerMode() && isConnectedAccountSession(getAuthSessionSnapshot().data);

/**
 * A generation the store is waiting on; replaced when the direction changes. `key` is its request
 * key: kept across retries of an unanswered request (so a lost reply can't buy a second song) and
 * used to cancel it when it's superseded.
 */
let making: { token: number; key: string; stop: () => void } | null = null;
let makeToken = 0;

/** Drops a generation nobody will hear, on the server too, so it isn't made (or paid for). */
const abandon = (job: { key?: string; jobId?: string }): void => {
  const args = job.jobId ? { jobId: job.jobId } : job.key ? { clientRequestKey: job.key } : null;
  if (args) void backendClient.call("media.cancel", args).catch(() => undefined);
};

const stopMaking = (): void => {
  if (!making) return;
  const { key, stop } = making;
  making = null;
  stop();
  abandon({ key });
};

/** Longest a song may take before it's given up on. */
const JOB_LIMIT_MS = 6 * 60_000;

const problemOf = (error: unknown): MusicProblem | "retry" => {
  if (error instanceof BackendRequestError) {
    if (error.code === "UNAUTHENTICATED") return { kind: "sign-in" };
    if (error.reason === "capability_required") return { kind: "plan" };
    if (error.reason === "usage_limit") return { kind: "limit", message: error.message };
    if (error.reason === "provider_busy" || error.code === "RATE_LIMITED" || error.retryable) return "retry";
  }
  return "retry";
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Follows one media job to its end: the song's link and length, or null when it failed or vanished. */
const followJob = (jobId: string, token: number): Promise<{ url: string; duration?: number } | null> =>
  new Promise((resolve) => {
    let done = false;
    let unwatch: (() => void) | null = null;
    const finish = (value: { url: string; duration?: number } | null) => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      unwatch?.();
      resolve(value);
    };
    const limit = setTimeout(() => finish(null), JOB_LIMIT_MS);
    if (making?.token === token) making.stop = () => finish(null);
    unwatch = backendClient.watch(
      "media.job",
      { jobId },
      (job) => {
        if (!job) {
          finish(null);
          return;
        }
        if (job.status === "succeeded") {
          const output = extractOutput(job.output);
          const audio = (job.output as { audio?: { duration?: unknown } } | undefined)?.audio;
          finish(output.kind === "audio" ? { url: output.url, ...(typeof audio?.duration === "number" ? { duration: audio.duration } : {}) } : null);
        } else if (job.status === "failed" || job.status === "canceled") {
          finish(null);
        }
      },
      () => finish(null),
    );
    // The watch can answer at once from its cache, before `unwatch` was set.
    if (done) unwatch();
  });

const keepLocally = async (song: MusicSong, url: string): Promise<{ src: string; envelope: MusicEnvelope | null }> => {
  const cache = window.desktop?.music?.cache;
  if (!cache) return { src: url, envelope: null };
  const kept = await cache(url, song.id.replace(/[^A-Za-z0-9_-]/g, "")).catch(() => null);
  if (!kept?.ok || !kept.path) return { src: url, envelope: null };
  return { src: kept.path, envelope: await analyzeSong(kept.path) };
};

/** Makes the next song for the current direction, replacing any song still being made. */
const makeNext = (): void => {
  const genre = state.genre;
  if (!genre) return;
  stopMaking();
  const token = ++makeToken;
  const steer = state.steer;
  const ask = () => ({ key: `music-${crypto.randomUUID()}`, prompt: musicPrompt(genre, steer) });
  let request = ask();
  making = { token, key: request.key, stop: () => undefined };
  const current = () => making?.token === token;
  const placeholder: MusicSong = { id: `pending-${token}`, genre, steer, state: "making" };
  set({ next: placeholder, problem: null });
  void (async () => {
    for (let attempt = 0; attempt < MAKE_ATTEMPTS; attempt += 1) {
      if (!current()) return;
      if (!signedIn()) {
        making = null;
        set({ next: null, problem: { kind: "sign-in" }, advanceWhenReady: false });
        return;
      }
      let jobId: string;
      try {
        const accepted = await backendClient.call("media.generate", {
          model: STELLA_MEDIA_MODELS.music,
          input: { prompt: request.prompt },
          clientRequestKey: request.key,
        });
        jobId = accepted.jobId;
      } catch (error) {
        if (!current()) return;
        const problem = problemOf(error);
        if (problem !== "retry") {
          making = null;
          set({ next: null, problem, advanceWhenReady: false });
          return;
        }
        // Unanswered or refused for now: the same key again, so it's never made twice.
        await wait(4_000 * (attempt + 1));
        continue;
      }
      if (!current()) {
        // Accepted after it was superseded.
        abandon({ jobId });
        return;
      }
      const finished = await followJob(jobId, token);
      if (!current()) return;
      if (!finished) {
        // That song failed: the next try is a new request.
        request = ask();
        if (making) making.key = request.key;
        await wait(2_000);
        continue;
      }
      const song: MusicSong = { id: jobId, genre, steer, state: "making", ...(finished.duration ? { duration: finished.duration } : {}) };
      const { src, envelope } = await keepLocally(song, finished.url);
      if (!current()) return;
      making = null;
      onReady({ ...song, state: "ready", src, envelope });
      return;
    }
    if (current()) {
      making = null;
      set({ next: null, problem: { kind: "failed" }, advanceWhenReady: false });
    }
  })();
};

const onReady = (song: MusicSong): void => {
  set({ next: song });
  if (!state.current || state.advanceWhenReady) advance();
};

/** The next song becomes the current one, and the one after it starts being made. */
const advance = (): void => {
  const next = state.next;
  if (!next || next.state !== "ready") return;
  const recent = state.current?.state === "ready" ? [state.current, ...state.recent.filter((song) => song.id !== state.current!.id)].slice(0, RECENT_MAX) : state.recent;
  set({ current: next, next: null, playing: true, advanceWhenReady: false, recent });
  makeNext();
};

export const music = {
  /** Starts (or switches to) a genre; the music keeps coming from it. */
  choose(genre: MusicGenre): void {
    uiState.setItem(GENRE_KEY, genre);
    if (!signedIn()) {
      set({ genre, problem: { kind: "sign-in" } });
      return;
    }
    const same = genre === state.genre && (state.current !== null || state.next !== null);
    set({ genre, problem: null });
    if (same) {
      if (state.current && !state.playing) set({ playing: true });
      return;
    }
    set({ advanceWhenReady: state.current !== null });
    makeNext();
  },

  /** The one hint that guides what comes next; the next song is made with it and plays when ready. */
  steer(text: string): void {
    const steer = text.trim().slice(0, 300);
    if (steer === state.steer) return;
    uiState.setItem(STEER_KEY, steer);
    set({ steer });
    if (!state.genre || !signedIn()) return;
    set({ advanceWhenReady: state.current !== null });
    makeNext();
  },

  /** Something outside the app (lock screen, headphones, a call) paused or resumed the song: follow it. */
  followPlayer(playing: boolean): void {
    if (state.current && state.playing !== playing) set({ playing });
  },

  toggle(): void {
    if (state.current) {
      set({ playing: !state.playing });
      return;
    }
    if (state.genre) this.choose(state.genre);
  },

  /** Next song now when it's ready; until then the current one keeps playing. */
  skip(): void {
    if (state.next?.state === "ready") {
      advance();
      return;
    }
    set({ advanceWhenReady: true });
    if (!state.next) makeNext();
  },

  /** The player reached the end of the current song. */
  ended(): void {
    if (state.next?.state === "ready") {
      advance();
      return;
    }
    set({ advanceWhenReady: true, playing: false });
    if (!state.next) makeNext();
  },

  /** Plays a song from this session's list again; the station carries on after it. */
  replay(id: string): void {
    const song = state.recent.find((entry) => entry.id === id);
    if (!song) return;
    const recent = state.current?.state === "ready" ? [state.current, ...state.recent.filter((entry) => entry.id !== id && entry.id !== state.current!.id)] : state.recent.filter((entry) => entry.id !== id);
    set({ current: song, playing: true, recent: recent.slice(0, RECENT_MAX) });
    if (!state.next) makeNext();
  },

  /** The player couldn't play the current song: stop here rather than buy more songs it can't play. */
  playbackFailed(): void {
    set({ playing: false, advanceWhenReady: false, problem: { kind: "failed" } });
  },

  /** After a sign-in, a plan change or a failure: try the current direction again. */
  retry(): void {
    set({ problem: null });
    if (state.next?.state === "ready") {
      advance();
      return;
    }
    if (state.genre) {
      set({ advanceWhenReady: state.current !== null });
      makeNext();
    }
  },

  clearProblem(): void {
    set({ problem: null });
  },
};

// Another account (or a sign-out) ends the station: nothing of one account plays or spends on another's.
let identity = getAuthSessionSnapshot().identityRevision;
subscribeAuthSession(() => {
  const revision = getAuthSessionSnapshot().identityRevision;
  if (revision === identity) return;
  identity = revision;
  stopMaking();
  set({ current: null, next: null, playing: false, advanceWhenReady: false, problem: null, recent: [] });
});
