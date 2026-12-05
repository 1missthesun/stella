// Hands-free dictation, started by "Hey Stella" (Settings → Audio): the message sends itself once the
// speaker stops, after a pause long enough that a thinking pause mid-sentence doesn't send half a
// thought, or at once when it ends with the closing phrase, which is taken off the message.

import { SPEECH_TUNING, type SpeechTuning } from "./dictation-estimate.js";

/**
 * Quiet after the last speech that ends the message. Measured on 5.5 h of conversational podcast
 * speech (Rev16) by word timings: thinking pauses inside a sentence this long come 0.057 times a
 * minute, so 1.9% of 20 s messages would be cut (2 s: 4.2%, 3 s: 0.6%); on TED talks 0.5%.
 */
export const HANDS_FREE_END_PAUSE_MS = 2_500;
/** Quiet after the closing phrase before it sends: speech going on after it means the phrase was part of a sentence. */
export const HANDS_FREE_PHRASE_QUIET_MS = 500;
/** Nothing said this long after the wake: the dictation is dropped without a sound. */
export const HANDS_FREE_NOTHING_SAID_MS = 6_000;
/** Speech shorter than this (a cough, a knock) doesn't count as having started the message. */
export const HANDS_FREE_MIN_SPEECH_MS = 300;
/**
 * Speech detection for the end: the estimate's speaker gate (8 dB) drops soft words and makes
 * pauses that aren't there (on TED talks 18.5% of 20 s messages had a false 2 s pause, 6.4% at 16 dB).
 */
export const HANDS_FREE_SPEECH_TUNING: SpeechTuning = { ...SPEECH_TUNING, speakerGateDb: 16 };

/**
 * Said as its own sentence at the end of a message, it sends at once and isn't part of the message.
 * Its own sentence: the transcriber puts a stop or comma before it (the speaker paused), so the
 * same words inside a sentence ("when I say send message to the group…") never send.
 */
export const HANDS_FREE_CLOSING_PHRASE = "send message";

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

const PHRASE_WORDS = words(HANDS_FREE_CLOSING_PHRASE);
const SEPARATOR = String.raw`[\s,.;:!?…'"“”‘’()\-–—]`;
/** The phrase as the last sentence or clause: at the start, or after a stop, comma or dash. */
const phraseAtEnd = new RegExp(
  String.raw`(^|[.,;:!?…\-–—]["'”’)]*)\s*` + PHRASE_WORDS.join(String.raw`${SEPARATOR}+`) + String.raw`${SEPARATOR}*$`,
  "iu",
);
/** "Hey Stella" at the start, after any hesitation ("Um, hey, Stella."). */
const leadingWake = new RegExp(String.raw`^${SEPARATOR}*(?:(?:um+|uh+|erm?|hmm+|oh|ah|hey|hi|okay|ok)${SEPARATOR}+)*stella(?![\p{L}\p{N}]|['’]\p{L})${SEPARATOR}*`, "iu");

/** The transcript so far ends with the closing phrase as its own sentence. */
export function endsWithClosingPhrase(text: string): boolean {
  return phraseAtEnd.test(withoutWake(text.trim()));
}

const withoutWake = (text: string): string => {
  const wake = leadingWake.exec(text);
  return wake ? text.slice(wake[0].length) : text;
};

/** The message a hands-free dictation sends: without a leading "Hey Stella" (the wake itself) or the closing phrase at its end. */
export function handsFreeMessage(transcript: string): string {
  let text = transcript.trim();
  const unwoken = withoutWake(text);
  if (unwoken !== text) text = unwoken.charAt(0).toLocaleUpperCase() + unwoken.slice(1);
  const phrase = phraseAtEnd.exec(text);
  if (phrase) text = (text.slice(0, phrase.index) + phrase[1]).replace(/[\s,;:\-–—]+$/u, "");
  return text.trim();
}