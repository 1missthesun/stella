"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SITE_GUIDE_TOOLS } from "@stella/contracts/site-guide";
import {
  WORKING_INDICATOR_LONG_THINKING_MS,
  WORKING_INDICATOR_LONG_TOOL_MS,
  WORKING_INDICATOR_THINKING_LABEL_MS,
  getWorkingIndicatorThinkingText,
} from "@stella/contracts/working-status";
import { StellaCharacter, type StellaCharacterState } from "@/components/landing/stella-character";
import { APP_TIMING } from "@/components/stella-demo/app-timing.generated";

/**
 * The app's working indicator, as the desktop chat draws it (desktop-rune `InlineWorkingIndicator` +
 * `WorkingIndicator` + `SwapText` + `TextShimmer`), on the DOM classes the site already carries from the
 * app (`components/stella-demo/app.generated.css`): Stella's mark in an assistant bubble at the end of the
 * chat, shown 300 ms after a send, with what she's doing in shimmering words that swap as they change.
 * The reply takes its place when it lands.
 */

const SHOW_DELAY_MS = APP_TIMING.indicatorShowDelayMs;
const MIN_VISIBLE_MS = APP_TIMING.indicatorMinVisibleMs;
const ENTER_MS = APP_TIMING.indicatorEnterMs;
const LEAVE_MS = 220;
const POSE_ROTATE_MS = APP_TIMING.indicatorPoseRotateMs;
const SWAP_MS = 240;
const MARK_SIZE = APP_TIMING.indicatorMarkSize;
const SHIMMER_WINDOW = 0.44;

/** What the site's two tools say while they run, in Stella's own voice (the app's tables are about a computer). */
const TOOL_WORDS: Record<string, { now: readonly string[]; still: string }> = {
  [SITE_GUIDE_TOOLS.search]: { now: ["Looking it up", "Checking the docs", "Finding out", "Looking that up", "Hunting it down"], still: "Still looking" },
  [SITE_GUIDE_TOOLS.read]: { now: ["Reading", "Reading through", "Looking it over", "Taking a look", "Having a read"], still: "Still reading" },
};
const FALLBACK_WORDS = { now: ["Working on it", "One moment", "Just a sec"], still: "Still working on it" } as const;

type Pose = Extract<StellaCharacterState, "working" | "writing" | "searching" | "reading">;
const TOOL_POSES: readonly Pose[] = ["working", "writing", "searching", "reading"];

const hash = (seed: string): number => {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

/** desktop-rune `pickWorkingIndicatorToolPose`: a pose from the seed, never the one just shown. */
const pickPose = (seed: string, avoid?: StellaCharacterState): Pose => {
  let i = hash(seed) % TOOL_POSES.length;
  if (TOOL_POSES[i] === avoid) i = (i + 1) % TOOL_POSES.length;
  return TOOL_POSES[i]!;
};

const pick = (options: readonly string[], seed: string) => options[hash(seed) % options.length]!;

/** The marks where the words change. */
const STRETCH_MARKS = [WORKING_INDICATOR_THINKING_LABEL_MS, WORKING_INDICATOR_LONG_THINKING_MS, WORKING_INDICATOR_LONG_TOOL_MS];

/** How far into `stretch` it is, as the last of the marks where the words change that it has passed (0 before the first). */
function useStretchMs(stretch: string): number {
  const [passed, setPassed] = useState({ stretch, ms: 0 });
  // A new stretch starts from nothing (one coming back, too).
  if (passed.stretch !== stretch) setPassed({ stretch, ms: 0 });
  useEffect(() => {
    const timers = STRETCH_MARKS.map((ms) =>
      setTimeout(() => setPassed((last) => (last.stretch === stretch && last.ms < ms ? { stretch, ms } : last)), ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [stretch]);
  return passed.stretch === stretch ? passed.ms : 0;
}

/** Holds each value on screen at least `ms` (a status that flashes by still reads), as the app's `useMinimumVisibleValue`. */
function useHeld<T>(value: T, ms: number, same: (a: T, b: T) => boolean): T {
  const [shown, setShown] = useState(value);
  const since = useRef(0);
  useEffect(() => {
    if (same(shown, value)) return;
    const wait = Math.max(0, since.current + ms - performance.now());
    const timer = setTimeout(() => {
      since.current = performance.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(timer);
  }, [value, shown, ms, same]);
  return shown;
}

/** desktop-ui's `TextShimmer`: a 44%-wide lighter window sweeps across the words, then rests; on the compositor. */
const TextShimmer = memo(function TextShimmer({ text }: { text: string }) {
  const sweep = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const a = sweep.current;
    const b = inner.current;
    if (!a || !b || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const duration = Math.max(1400, Math.min(4000, text.length * 95));
    const sweepMs = Math.min(2200, Math.max(1400, duration * 0.85));
    const restMs = Math.max(3000, duration * 1.5);
    const total = sweepMs + restMs;
    const end = sweepMs / total;
    const options = { duration: total, iterations: Infinity } as const;
    const animations = [
      a.animate(
        [
          { transform: "translate3d(-100%, 0, 0)", offset: 0, easing: "ease-in-out" },
          { transform: `translate3d(calc(100% / ${SHIMMER_WINDOW}), 0, 0)`, offset: end },
          { transform: `translate3d(calc(100% / ${SHIMMER_WINDOW}), 0, 0)`, offset: 1 },
        ],
        options,
      ),
      b.animate(
        [
          { transform: `translate3d(${SHIMMER_WINDOW * 100}%, 0, 0)`, offset: 0, easing: "ease-in-out" },
          { transform: "translate3d(-100%, 0, 0)", offset: end },
          { transform: "translate3d(-100%, 0, 0)", offset: 1 },
        ],
        options,
      ),
    ];
    return () => animations.forEach((animation) => animation.cancel());
  }, [text]);
  return (
    <span className="text-shimmer text-shimmer--active">
      <span className="text-shimmer__base">{text}</span>
      <span ref={sweep} className="text-shimmer__sweep" aria-hidden="true">
        <span ref={inner} className="text-shimmer__sweep-text">
          {text}
        </span>
      </span>
    </span>
  );
});

/** desktop-ui's `SwapText`: the old words rise out while the new ones rise in, stacked in one cell. */
function SwapText({ text }: { text: string }) {
  const [first] = useState(text);
  const [layers, setLayers] = useState<{ text: string; key: number; out: boolean }[]>(() => [{ text, key: 0, out: false }]);
  // New words take over in the same render: the live layer rises out and theirs rises in (keys only grow, so the newest is last).
  if (layers.find((layer) => !layer.out)?.text !== text) {
    const key = layers[layers.length - 1]!.key + 1;
    setLayers([...layers.filter((layer) => !layer.out).map((layer) => ({ ...layer, out: true })), { text, key, out: false }]);
  }
  const leaving = layers.some((layer) => layer.out);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLayers((current) => current.filter((layer) => !layer.out)), SWAP_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  return (
    <span className="swap-text working-status">
      {layers.map((layer) => (
        <span
          key={layer.key}
          className={`swap-text__layer ${layer.out ? "swap-text__layer--out" : layer.key === 0 && layer.text === first ? "swap-text__layer--initial-static" : "swap-text__layer--in"}`}
          aria-hidden={layer.out || undefined}
        >
          {layer.out ? layer.text : <TextShimmer text={layer.text} />}
        </span>
      ))}
    </span>
  );
}

type Shown = { status: string; pose: StellaCharacterState };
const sameShown = (a: Shown, b: Shown) => a.status === b.status && a.pose === b.pose;

/** desktop-rune `WorkingIndicator`: Stella in the assistant bubble, her pose and words following what she's doing. */
function WorkingBubble({ tool, live }: { tool: { name: string; id: string } | undefined; live: boolean }) {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setEpoch((n) => n + 1), POSE_ROTATE_MS);
    return () => clearInterval(timer);
  }, [live]);
  const stretchMs = useStretchMs(tool ? `tool:${tool.id}` : "thinking");
  const [seed] = useState(() => `${Date.now()}-${Math.random()}`);
  // Discrete steps of the stretch, so what's shown (and the pose it picks) changes only when the words do.
  const longTool = Boolean(tool) && stretchMs >= WORKING_INDICATOR_LONG_TOOL_MS;
  const thinkingText = tool ? "" : getWorkingIndicatorThinkingText(stretchMs);
  const step = `${tool ? `${tool.name}:${tool.id}` : ""}|${epoch}|${longTool}|${thinkingText}`;
  const pickShown = (previousPose: StellaCharacterState | undefined): Shown => {
    const poseSeed = `${tool?.id ?? seed}:${epoch}`;
    if (tool) {
      const words = TOOL_WORDS[tool.name] ?? FALLBACK_WORDS;
      return { status: longTool ? words.still : pick(words.now, tool.id), pose: pickPose(poseSeed, previousPose) };
    }
    return { status: thinkingText, pose: thinkingText ? pickPose(poseSeed, previousPose) : "thinking" };
  };
  // Each step picks its pose once, never the one it follows.
  const [current, setCurrent] = useState(() => ({ step, display: pickShown(undefined) }));
  if (current.step !== step) setCurrent({ step, display: pickShown(current.display.pose) });
  const display = current.step === step ? current.display : pickShown(current.display.pose);
  // A tool's words stay up long enough to read; thinking gives way at once.
  const held = useHeld(display, tool ? MIN_VISIBLE_MS : 0, sameShown);
  const dotsOnly = held.pose === "thinking" && !held.status;
  return (
    <div className="working-indicator inline-working-indicator__indicator" data-mode={dotsOnly ? "thinking" : "tool"}>
      <div className="indicator-stella">
        <StellaCharacter size={MARK_SIZE} state={held.pose} eyeColor="var(--surface-base)" />
      </div>
      {dotsOnly ? null : <SwapText text={held.status} />}
    </div>
  );
}

export type IndicatorPhase = "vacated" | "reserved" | "entering" | "shown" | "leaving";

/**
 * desktop-rune `InlineWorkingIndicator`'s timing: while `active`, the row holds its place at once and the
 * bubble pops in after `SHOW_DELAY_MS`; a reply that lands (`replyLanded`) takes its place in the same frame;
 * a turn that ends without one leaves after the bubble has shown for `MIN_VISIBLE_MS`.
 */
export function useIndicatorPhase(active: boolean, replyLanded: boolean): IndicatorPhase {
  const [phase, setPhase] = useState<IndicatorPhase>("vacated");
  const shownAt = useRef(0);
  // The moves that follow the turn itself happen in the render that sees it, so they land in its frame.
  const settled = active
    ? phase === "vacated" || phase === "leaving"
      ? "reserved"
      : phase
    : phase !== "vacated" && (replyLanded || phase === "reserved")
      ? "vacated"
      : phase;
  if (settled !== phase) setPhase(settled);
  // A turn that ends without a reply: the bubble leaves once it has shown long enough.
  const ending = !active && (settled === "entering" || settled === "shown");
  useLayoutEffect(() => {
    if (!ending) return;
    const timer = setTimeout(() => setPhase("leaving"), Math.max(0, shownAt.current + MIN_VISIBLE_MS - performance.now()));
    return () => clearTimeout(timer);
  }, [ending]);
  useEffect(() => {
    if (phase === "reserved") {
      const timer = setTimeout(() => {
        shownAt.current = performance.now();
        setPhase("entering");
      }, SHOW_DELAY_MS);
      return () => clearTimeout(timer);
    }
    if (phase === "entering") {
      const timer = setTimeout(() => setPhase("shown"), ENTER_MS);
      return () => clearTimeout(timer);
    }
    if (phase === "leaving") {
      const timer = setTimeout(() => setPhase("vacated"), LEAVE_MS);
      return () => clearTimeout(timer);
    }
  }, [phase]);
  return phase;
}

/** The working indicator row at the end of the chat. */
export function InlineWorkingIndicator({ phase, tool, gap }: { phase: IndicatorPhase; tool: { name: string; id: string } | undefined; gap: number }) {
  const bubble = phase === "entering" || phase === "shown" || phase === "leaving";
  return (
    <div className="event-list-working-indicator" style={{ marginTop: gap }} role="status" aria-label={bubble ? "Stella is working" : undefined}>
      <div className={`inline-working-indicator inline-working-indicator--${phase === "shown" ? "shown" : phase}`}>
        {bubble ? <WorkingBubble tool={tool} live={phase !== "leaving"} /> : null}
      </div>
    </div>
  );
}