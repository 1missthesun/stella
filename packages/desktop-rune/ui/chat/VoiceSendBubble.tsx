import { useEffect, useState } from "react";
import type { VoiceRowState } from "@/features/chat/conversation-row-types";
import { voiceSends } from "@/features/dictation/services/voice-sends";
import { useT } from "@/shared/i18n";
import { Icon, Icons } from "../kit";
import { APP_TRACKING } from "../kit/compat";
import { useTokens } from "../theme";
import { useChatSurfaceLook } from "./chat-text";

/**
 * A sent dictation's bubble while its transcript isn't in (`voiceSends`): a waveform in the
 * bubble's text colour, a line tall, so the bubble has a one-line message's height and grows from
 * there into the text. Each bar breathes on its own phase, high in the middle and low at the ends.
 */
const BARS = [0.42, 0.62, 0.86, 1, 0.78, 0.94, 0.7, 0.88, 0.6, 0.4];
const BAR_W = 3;
const BAR_GAP = 3;
const WAVE_PERIOD = 1.15;

/** Keyframes a bar's breath is sampled at: enough for a smooth curve on a linear ease. */
const WAVE_STEPS = 12;

/**
 * Each bar's breath starts partway through its cycle (a phase, not a delay), so every bar is
 * already moving in the bubble's first frame instead of waiting flat for its turn.
 */
const barLoop = (index: number, peak: number) => {
  const phase = (index * 0.37) % 1;
  const frames = [];
  for (let step = 0; step <= WAVE_STEPS; step += 1) {
    const at = step / WAVE_STEPS;
    const swing = (1 - Math.cos(2 * Math.PI * (at + phase))) / 2;
    frames.push({ at, scaleY: 0.3 + (peak - 0.3) * swing });
  }
  return {
    kind: "sequence" as const,
    essential: true,
    period: WAVE_PERIOD,
    ease: "linear" as const,
    origin: [0.5, 0.5] as [number, number],
    frames,
  };
};

/** Swapped out within a frame: the waveform and the Retry label replace each other, never overlap. */
const GONE_AT_ONCE = { opacity: 0, dur: 0.01 } as const;

/** How long the waveform takes to fade out in place before the bubble grows into the text. */
export const WAVE_OUT_MS = 110;

export function VoiceWave({ fading = false }: { fading?: boolean }) {
  const t = useT();
  const tokens = useTokens();
  const line = useChatSurfaceLook().text.lineHeight;
  const barH = Math.round(line * 0.8);
  return (
    <row key="wave" h={line} align="center" gap={BAR_GAP} px={2} role="img" label={t("features.dictation.voiceBubble.transcribing")} exit={GONE_AT_ONCE} opacity={fading ? 0 : 1} scale={fading ? 0.9 : 1} motion={{ dur: WAVE_OUT_MS / 1000, bounce: 0 }}>
      {BARS.map((peak, index) => (
        <box key={index} w={BAR_W} h={barH} radius={BAR_W / 2} fill={tokens.c.chatUserBubbleText} opacity={0.9} loop={barLoop(index, peak)} />
      ))}
    </row>
  );
}

/** The failed dictation's bubble: pressing it transcribes the kept recording again. */
export function VoiceRetry({ id }: { id: string }) {
  const t = useT();
  const tokens = useTokens();
  const look = useChatSurfaceLook().text;
  return (
    <row key="retry" h={look.lineHeight} align="center" gap={6} px={2} exit={GONE_AT_ONCE} role="button" focusable cursor="pointer" label={t("features.dictation.voiceBubble.retryLabel")} onPress={() => voiceSends.retry(id)}>
      <Icon icon={Icons.stella.RotateCcw} size={15} color={tokens.c.chatUserBubbleText} />
      <text size={look.size} weight={500} lineHeight={look.lineHeight} tracking={APP_TRACKING} color={tokens.c.chatUserBubbleText}>
        {t("features.dictation.voiceBubble.retry")}
      </text>
    </row>
  );
}

const MARK_TEXT = { size: 12, lineHeight: 17.4, tracking: APP_TRACKING };

/** Under a failed dictation's bubble: what happened, and the way to let it go. */
export function VoiceFailedMark({ id }: { id: string }) {
  const t = useT();
  const tokens = useTokens();
  return (
    <row justify="end" align="center" gap={6} mt={4}>
      <text {...MARK_TEXT} color={tokens.c.textMuted}>
        {t("features.dictation.voiceBubble.failed")}
      </text>
      <box role="button" focusable cursor="pointer" onPress={() => voiceSends.dismiss(id)}>
        <text {...MARK_TEXT} color={tokens.c.textMuted} hoverColor={tokens.c.foreground} underline>
          {t("features.dictation.voiceBubble.remove")}
        </text>
      </box>
    </row>
  );
}

/**
 * How long the text stays hidden as its bubble starts flying from the waveform's: the flight draws
 * it scaled down to the small frame, so it shows only once the frame is near its size.
 */
export const TEXT_HELD_MS = 170;

export type VoiceMorph = {
  /** The row was a sent dictation: its text's bubble flies from the waveform's. */
  wasVoice: boolean;
  /** The transcript is in and the waveform is fading out where it is, before the text's bubble flies. */
  waveFading: boolean;
  /** The text's bubble is flying in and its text isn't shown yet. */
  textHeld: boolean;
};

/**
 * A sent dictation's bubble turning into its message: the waveform fades out in place first
 * (`WAVE_OUT_MS`), then the text's bubble takes over, so the two are never drawn over each other.
 * Decided while rendering, so each step is on in the commit it starts.
 */
export function useVoiceMorph(voice: VoiceRowState | undefined): VoiceMorph {
  const [seen, setSeen] = useState<VoiceRowState | undefined>(voice);
  const [wasVoice, setWasVoice] = useState(Boolean(voice));
  const [landedAt, setLandedAt] = useState(0);
  const [, recheck] = useState(0);
  if (seen !== voice) {
    setSeen(voice);
    if (voice) setWasVoice(true);
    else if (seen && seen !== "leaving") setLandedAt(performance.now());
  }
  const since = landedAt > 0 && !voice ? performance.now() - landedAt : Infinity;
  const waveFading = since < WAVE_OUT_MS;
  const textHeld = since < WAVE_OUT_MS + TEXT_HELD_MS;
  useEffect(() => {
    if (!textHeld) return;
    const next = (waveFading ? WAVE_OUT_MS : WAVE_OUT_MS + TEXT_HELD_MS) - (performance.now() - landedAt);
    const timer = setTimeout(() => recheck((n) => n + 1), Math.max(0, next) + 8);
    return () => clearTimeout(timer);
  }, [landedAt, textHeld, waveFading]);
  return { wasVoice: wasVoice || Boolean(voice), waveFading, textHeld: textHeld && !waveFading };
}
