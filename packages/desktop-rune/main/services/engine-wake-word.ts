// "Hey Stella" in the engine (engine/src/wake.rs, feature `wake-word`): the engine listens on the
// default microphone and runs the wake word there, so audio never crosses to this process; it
// reports only `listening`, `wake` and `failed`. Same controls as the older `wakeword_listener`
// helper (wakeword-service.ts), which engines without the feature still use on macOS and Windows.

import { getFileLogger } from "@stella/node-shared/observability/file-logger";
import { engine, onEngine } from "../../host/platform/engine.ts";
import { ensureWakeModels } from "./wake-word-model.js";

export const engineHasWakeWord = (): boolean =>
  (process.env.STELLA_RUNE_ENGINE_FEATURES ?? "").split(/[\s,]+/).includes("wake-word");

type Options = {
  onWake: (event: { score: number }) => void;
};

/** Listener generations are numbered across every host generation in this process. */
const generations = ((globalThis as Record<symbol, unknown>)[Symbol.for("stella.wakeWord.generation")] ??= { last: 0 }) as { last: number };

export class EngineWakeWord {
  private enabled = false;
  private paused = false;
  private disposed = false;
  private generation: number | null = null;
  private models: Promise<{ stage1: string; stage2: string }> | null = null;
  private readonly downloads = new AbortController();
  private readonly unsubscribe: () => void;

  constructor(private readonly options: Options) {
    this.unsubscribe = onEngine("wake", (event) => this.onEvent(event));
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.sync();
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.sync();
  }

  /** After a sleep: the microphone may be another one now. */
  restart(): void {
    this.stop();
    this.sync();
  }

  dispose(): void {
    this.disposed = true;
    this.downloads.abort();
    this.stop();
    this.unsubscribe();
  }

  private get wanted(): boolean {
    return this.enabled && !this.paused && !this.disposed;
  }

  private sync(): void {
    if (!this.wanted) {
      this.stop();
      return;
    }
    if (this.generation !== null) return;
    const generation = (generations.last += 1);
    this.generation = generation;
    this.models ??= ensureWakeModels(this.downloads.signal);
    void this.models.then(
      (models) => {
        // Paused, turned off or restarted while the models came.
        if (this.generation !== generation || !this.wanted) return;
        // A test copy hears its stand-in microphone, never a device (host/services/test-microphone.ts).
        const test = process.env.RUNE_TEST_MIC?.trim();
        engine()?.wake.start({ gen: generation, ...models, ...(test && test !== "real" ? { testMic: test } : {}) });
      },
      (error) => {
        this.models = null;
        if (this.disposed) return;
        getFileLogger()?.warn("wake-word.unavailable", { error: error instanceof Error ? error.message : String(error) });
      },
    );
  }

  private stop(): void {
    const generation = this.generation;
    if (generation === null) return;
    this.generation = null;
    engine()?.wake.stop(generation);
  }

  private onEvent(event: { gen: number; kind: string; score?: number; device?: string; isa?: string; message?: string }): void {
    if (event.gen !== this.generation) return;
    if (event.kind === "wake") {
      getFileLogger()?.process("wake-word.heard", { score: event.score });
      console.log(`[wake-word] heard "Hey Stella" (score=${(event.score ?? 0).toFixed(3)})`);
      try {
        this.options.onWake({ score: event.score ?? 0 });
      } catch (error) {
        console.warn("[wake-word] onWake threw:", error);
      }
    } else if (event.kind === "listening") {
      getFileLogger()?.process("wake-word.listening", { device: event.device, isa: event.isa });
    } else if (event.kind === "failed") {
      getFileLogger()?.warn("wake-word.failed", { message: event.message });
      console.warn(`[wake-word] ${event.message}`);
    }
  }
}