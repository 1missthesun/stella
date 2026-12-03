import { useEffect, useMemo, useRef, useState } from "react";
import { VOICE_DITHER_FPS, voiceDitherPath, type DitherClear } from "@stella/contracts/voice-dither";
import type { HostElement } from "../../host/reconciler";
import { useReducedMotion } from "@/shared/lib/interface-preferences";
import type { VoiceRowState } from "@/features/chat/conversation-row-types";
import { voiceSends } from "@/features/dictation/services/voice-sends";
import { useT } from "@/shared/i18n";
import { Icon, Icons } from "../kit";
import { APP_TRACKING } from "../kit/compat";
import { useTokens } from "../theme";
import { useChatSurfaceLook } from "./chat-text";
import { UserMessageBody } from "./UserMessageBody";

/** Points per dither block: the bubble's field is a grid of these. */
const DITHER_CELL = 3;
/** The field's ink, a share of the bubble's text colour: low enough that it reads as texture on the bubble, not a light. */
const DITHER_INK = 0.3;
/** The label's share of the text colour, over the field. */
const LABEL_INK = 0.72;
const LABEL = { size: 12, weight: 500, lineHeight: 16, tracking: APP_TRACKING };
/** Room the label needs beyond its own width before it shows (a one-word dictation's bubble is too narrow for it). */
const LABEL_ROOM = 20;
/** Laid out when no speech was measured at all, so the bubble isn't a sliver. */
const NO_SHAPE = "message";

/** Swapped out within a frame: the field and the Retry label replace each other, never overlap. */
const GONE_AT_ONCE = { opacity: 0, dur: 0.01 } as const;

/** How long the field takes to fade out in place before the bubble turns into the text. */
export const WAVE_OUT_MS = 110;
/**
 * How long a sent dictation's bubble stays plain before its field shows. Its transcript usually
 * lands first (in the app ~90–180 ms after Send, the bubble drawn ~35 ms after it), so most sends
 * go from an empty bubble straight to their text and never flash a field they had no time to show.
 */
export const FIELD_DELAY_MS = 260;
/** The field fading in from the bubble's colour, gently. */
const FIELD_IN_MS = 280;
/** Once it has started to show, the field stays at least this long (its fade-in included), so it never blinks. */
export const FIELD_MIN_MS = 600;

/**
 * The waveform in ordered dither (`voiceDitherPath`), filling the bubble: stepped at
 * `VOICE_DITHER_FPS` straight on the drawing (no React render per step), one path per step.
 */
function VoiceDither({ w, h, clear }: { w: number; h: number; clear: DitherClear | null }) {
  const tokens = useTokens();
  const still = useReducedMotion();
  const vector = useRef<HostElement | null>(null);
  const color = tokens.c.chatUserBubbleText;
  const clearKey = clear ? `${clear.x},${clear.y},${clear.w},${clear.h}` : "";
  const first = useMemo(() => [{ d: voiceDitherPath(w, h, 0, DITHER_CELL, clear), fill: color, opacity: DITHER_INK }], [w, h, clearKey, color]);
  useEffect(() => {
    if (still) return;
    const startedAt = performance.now();
    const timer = setInterval(() => {
      const t = Math.round(((performance.now() - startedAt) / 1000) * VOICE_DITHER_FPS) / VOICE_DITHER_FPS;
      vector.current?.set({ paths: [{ d: voiceDitherPath(w, h, t, DITHER_CELL, clear), fill: color, opacity: DITHER_INK }] });
    }, 1000 / VOICE_DITHER_FPS);
    return () => clearInterval(timer);
  }, [w, h, clearKey, color, still]);
  return <vector ref={vector} w={w} h={h} viewBox={[w, h]} paths={first} />;
}

/**
 * A sent dictation's bubble while its transcript isn't in (`voiceSends`): laid out with text as
 * long as the message is expected to be (`shape`, drawn as nothing, its four-line clamp and Show
 * more included), so the bubble already has the message's size, and filled with the dither
 * waveform and a quiet "Transcribing…". A failed one shows Retry, whose own size it reports
 * (`onRetrySize`) so the bubble is never smaller than it. `size`, the field's size when the row
 * already knows it, draws the field in the same frame as the bubble rather than a layout later.
 */
export function VoicePlaceholder({ id, shape, h, size, overflows, shown = true, fading = false, failed = false, onRetrySize }: { id: string; shape: string; h?: number; size?: { w: number; h: number }; overflows?: boolean; shown?: boolean; fading?: boolean; failed?: boolean; onRetrySize?: (size: { w: number; h: number }) => void }) {
  const t = useT();
  const tokens = useTokens();
  const [measured, setField] = useState<{ w: number; h: number } | null>(null);
  const field = size ? { w: Math.round(size.w), h: Math.round(size.h) } : measured;
  const [labelW, setLabelW] = useState(0);
  const label = t("app.chat.composer.transcribing");
  const fits = field !== null && labelW > 0 && labelW + LABEL_ROOM <= field.w;
  const clear = field && fits ? { x: (field.w - labelW) / 2, y: (field.h - LABEL.lineHeight) / 2, w: labelW, h: LABEL.lineHeight } : null;
  return (
    <col key="voice" w="full" minW={0} h={h}>
      <UserMessageBody text={shape.trim() || NO_SHAPE} ghost overflows={overflows} />
      <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} onSize={(r) => setField({ w: Math.round(r.w), h: Math.round(r.h) })}>
        {failed ? (
          <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center>
            <box shrink={false} onSize={onRetrySize ? (r) => onRetrySize({ w: Math.ceil(r.w), h: Math.ceil(r.h) }) : undefined}>
              <VoiceRetry id={id} />
            </box>
          </box>
        ) : (
          <box key="field" absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center inert role="img" label={t("features.dictation.voiceBubble.transcribing")} exit={GONE_AT_ONCE} opacity={shown && !fading ? 1 : 0} motion={{ dur: (fading ? WAVE_OUT_MS : FIELD_IN_MS) / 1000, bounce: 0 }}>
            {field && (shown || fading) ? (
              <box absolute={{ left: 0, top: 0 }}>
                <VoiceDither w={field.w} h={field.h} clear={clear} />
              </box>
            ) : null}
            <text {...LABEL} nowrap color={tokens.c.chatUserBubbleText} opacity={LABEL_INK} hidden={!fits} onSize={(r) => setLabelW(Math.ceil(r.w))}>
              {label}
            </text>
          </box>
        )}
      </box>
    </col>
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

export type VoiceMorph = {
  /** The row was a sent dictation: its bubble resizes to its text on a spring rather than at once. */
  wasVoice: boolean;
  /** The bubble is still the dictation's, not yet its text (the transcript may be in while a shown field finishes). */
  showsVoice: boolean;
  /** Its field is showing (`FIELD_DELAY_MS` after the bubble appeared, while the transcript wasn't in). */
  waveShown: boolean;
  /** The transcript is in and the field is fading out where it is, before the text fades in. */
  waveFading: boolean;
};

/**
 * A sent dictation's bubble turning into its message. It starts plain; only when its transcript
 * takes longer than `FIELD_DELAY_MS` does the field fade in, and then it stays at least
 * `FIELD_MIN_MS` and fades out in place (`WAVE_OUT_MS`) before the text fades in, so the two are
 * never drawn over each other. A transcript in before the field shows turns straight into its
 * text. Decided while rendering, so each step is on in the commit it starts.
 */
export function useVoiceMorph(voice: VoiceRowState | undefined): VoiceMorph {
  const [seen, setSeen] = useState<VoiceRowState | undefined>(voice);
  const [wasVoice, setWasVoice] = useState(Boolean(voice));
  const [sentAt, setSentAt] = useState(() => (voice ? performance.now() : 0));
  const [landedAt, setLandedAt] = useState(0);
  const [, recheck] = useState(0);
  if (seen !== voice) {
    setSeen(voice);
    if (voice) {
      setWasVoice(true);
      if (!seen) setSentAt(performance.now());
    } else if (seen && seen !== "leaving") setLandedAt(performance.now());
  }
  const now = performance.now();
  const revealAt = sentAt + FIELD_DELAY_MS;
  // Only a transcribing bubble grows a field; a failed one shows Retry at once, a leaving one goes.
  const waiting = voice === "transcribing";
  // The transcript came in after the field had started to show: it stays its minimum, then fades out.
  const wasShown = landedAt > 0 && !voice && sentAt > 0 && landedAt >= revealAt;
  const fadeAt = wasShown ? Math.max(landedAt, revealAt + FIELD_MIN_MS) : 0;
  const holding = wasShown && now < fadeAt;
  const waveFading = wasShown && now >= fadeAt && now < fadeAt + WAVE_OUT_MS;
  const waveShown = (waiting && sentAt > 0 && now >= revealAt) || holding;
  // The next moment one of these changes.
  const next = waiting && now < revealAt ? revealAt : holding ? fadeAt : waveFading ? fadeAt + WAVE_OUT_MS : 0;
  useEffect(() => {
    if (!next) return undefined;
    const timer = setTimeout(() => recheck((n) => n + 1), Math.max(0, next - performance.now()) + 8);
    return () => clearTimeout(timer);
  }, [next]);
  return { wasVoice: wasVoice || Boolean(voice), showsVoice: Boolean(voice) || holding || waveFading, waveShown, waveFading };
}
