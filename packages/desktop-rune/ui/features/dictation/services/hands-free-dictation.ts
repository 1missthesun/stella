import {
  HANDS_FREE_DRAFT_SILENCE_MS,
  HANDS_FREE_MIN_SPEECH_MS,
  HANDS_FREE_NOTHING_SAID_MS,
  HANDS_FREE_PHRASE_QUIET_MS,
  endsWithClosingPhrase,
  handsFreeMessage,
} from "@stella/contracts/dictation-hands-free";
import type { DictationSession } from "./dictation-session";
import type { VoiceSendTarget } from "./voice-sends";

const TICK_MS = 100;

/**
 * Watches a dictation "Hey Stella" started: the closing phrase with a short quiet after it sends
 * (`send`); a silence far longer than a thinking pause stops listening and keeps the draft
 * (`silence`). Nothing said for a few seconds after the wake is `nothingSaid`.
 */
export class HandsFreeEnd {
  private timer: ReturnType<typeof setInterval> | null = null;
  private listening = false;
  private done = false;

  constructor(
    private readonly session: DictationSession,
    private readonly on: { send: () => void; silence: () => void; nothingSaid: () => void },
  ) {}

  start(): void {
    if (this.timer || this.done) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    this.done = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private finish(then: () => void): void {
    if (this.done) return;
    this.stop();
    then();
  }

  private tick(): void {
    if (this.done) return;
    const { audioMs, speechMs, lastSpeechEndMs } = this.session.speechSoFar();
    if (speechMs < HANDS_FREE_MIN_SPEECH_MS) {
      if (audioMs >= HANDS_FREE_NOTHING_SAID_MS) {
        this.finish(this.on.nothingSaid);
        console.info("[dictation] hands-free end: nothing said");
      }
      return;
    }
    const quietMs = audioMs - lastSpeechEndMs;
    if (quietMs >= HANDS_FREE_DRAFT_SILENCE_MS) {
      this.finish(this.on.silence);
      console.info(`[dictation] hands-free end: silence ${Math.round(quietMs)} ms at ${Math.round(audioMs)} ms, kept as a draft`);
      return;
    }
    if (quietMs >= HANDS_FREE_PHRASE_QUIET_MS && !this.listening) void this.listenForPhrase(lastSpeechEndMs);
  }

  private async listenForPhrase(speechEndMs: number): Promise<void> {
    this.listening = true;
    try {
      const text = await this.session.tailText();
      if (this.done || text === null || !endsWithClosingPhrase(text)) return;
      // Speech that started again while the words were on their way belongs to the message.
      if (this.session.speechSoFar().lastSpeechEndMs !== speechEndMs) return;
      const { audioMs } = this.session.speechSoFar();
      this.finish(this.on.send);
      console.info(`[dictation] hands-free end: closing phrase ${Math.round(audioMs - speechEndMs)} ms after speech, at ${Math.round(audioMs)} ms`);
    } finally {
      this.listening = false;
    }
  }
}

/** Where a hands-free dictation's transcript goes once sent: without the wake or the closing phrase. */
export const handsFreeTarget = (target: VoiceSendTarget): VoiceSendTarget => ({
  ...target,
  deliver: (transcript) => target.deliver(handsFreeMessage(transcript)),
  fail: (message, retry) =>
    target.fail(message, retry ? async () => handsFreeMessage(await retry()) : null),
});