import { memo, useEffect, useRef, useState } from "react";
import { useT } from "@/shared/i18n";
import {
  DICTATION_WAVEFORM_BAR_WIDTH,
  createDictationWaveformState,
  dictationWaveformBarCount,
  dictationWaveformBarLook,
  dictationWaveformLevel,
  dictationWaveformOffset,
  stepDictationWaveform,
} from "@stella/contracts/dictation-waveform";
import { Icon, Icons, withStroke, type IconData } from "../kit";
import { derive, mixOklch, useTokens } from "../theme";
import type { HostElement } from "../../host/reconciler";
import type { VectorPath } from "../../host/rune-jsx/props";
import type { HostElement } from "../../host/reconciler";
import { onPhone } from "../shell/phone";

const CONTROL = 32;
/**
 * packages/mobile's DictationRecordingBar: 38 pt controls in one 44 pt row, cancel first and the
 * send button filled with the accent; its SF Symbols (x 17, check 18, arrow-up 17) drawn as large
 * as these line icons draw at the sizes below.
 */
const PHONE = { control: 38, row: 44, x: 23, check: 22, send: 19, stroke: 2.3, sendStroke: 2.8 } as const;
/** SF Symbols' checkmark is nearly as tall as it is wide; the line set's is a flat tick. */
const PHONE_CHECK: IconData = {
  name: "chat/dictation-check-phone",
  view: 24,
  body: '<g fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 13 10 17.5 18.5 5"/></g>',
};
const WAVEFORM_H = 32;
const WAVEFORM_FILL = 0.94;
const TNUM = "'tnum' 1";

const useDictationLook = () =>
  derive(useTokens(), "chat:dictation-bar", (k) => ({
    wave: mixOklch(k.c.textBase, 70, "transparent"),
    control: mixOklch(k.c.textBase, 7, "transparent"),
    controlIcon: mixOklch(k.c.textBase, 75, "transparent"),
  }));

const formatElapsed = (ms: number): string => {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSec / 60)}:${(totalSec % 60).toString().padStart(2, "0")}`;
};

type DictationRecordingBarProps = {
  className?: string;
  readLevel: () => number;
  elapsedMs: number;
  onCancel?: () => void;
  onConfirm?: () => void;
  showControls?: boolean;
  onSend?: () => void;
};

const SEND_ARROW_ICON = withStroke(Icons.stella.ArrowUp, 2.5);

/** desktop-ui's `DictationRecordingBar`: the live waveform, the timer, and cancel / transcribe / send. */
export const DictationRecordingBar = memo(function DictationRecordingBar({ readLevel, elapsedMs, onCancel, onConfirm, showControls = true, onSend }: DictationRecordingBarProps) {
  const t = useT();
  const c = useTokens().c;
  const look = useDictationLook();
  if (onPhone()) {
    return (
      <col grow={1} minW={0} gap={7} py={1}>
        <row minW={0} minH={PHONE.row} align="center" gap={8}>
          {showControls ? <DictationCancelButton onClick={onCancel} /> : null}
          <DictationWaveform readLevel={readLevel} color={look.wave} />
          <text shrink={false} px={4} size={12} features={TNUM} color={look.wave} role="status">
            {formatElapsed(elapsedMs)}
          </text>
          {showControls ? (
            <>
              {/* Stopping and sending leave the keyboard as it was. */}
              <DictationControl icon={PHONE_CHECK} iconSize={PHONE.check} color={c.textStrong} hoverColor={c.primary} title={t("features.dictation.stopAndTranscribe")} label={t("features.dictation.stopAndTranscribeLabel")} onPress={onConfirm} keepsKeyboard />
              {onSend ? (
                <DictationControl icon={withStroke(Icons.stella.ArrowUp, PHONE.sendStroke)} iconSize={PHONE.send} color={c.primaryForeground} hoverColor={c.primaryForeground} fill={c.primary} title={t("features.dictation.stopTranscribeSend")} label={t("features.dictation.stopTranscribeSendLabel")} onPress={onSend} keepsKeyboard />
              ) : null}
            </>
          ) : null}
        </row>
      </col>
    );
  }
  return (
    <col grow={1} minW={0} gap={7} py={1}>
      <row minW={0} minH={36} align="center" gap={8}>
        <DictationWaveform readLevel={readLevel} color={look.wave} />
        <text shrink={false} px={4} size={12} features={TNUM} color={look.wave} role="status">
          {formatElapsed(elapsedMs)}
        </text>
        {showControls ? (
          <>
            <DictationCancelButton onClick={onCancel} />
            <DictationControl icon={Icons.stella.Check} iconSize={18} color={c.textStrong} hoverColor={c.primary} title={t("features.dictation.stopAndTranscribe")} label={t("features.dictation.stopAndTranscribeLabel")} onPress={onConfirm} />
            {onSend ? (
              <DictationControl icon={SEND_ARROW_ICON} iconSize={16} color={c.textStrong} hoverColor={c.primary} title={t("features.dictation.stopTranscribeSend")} label={t("features.dictation.stopTranscribeSendLabel")} onPress={onSend} />
            ) : null}
          </>
        ) : null}
      </row>
    </col>
  );
});

export const DictationCancelButton = memo(function DictationCancelButton({ onClick }: { className?: string; onClick?: () => void }) {
  const t = useT();
  const c = useTokens().c;
  const look = useDictationLook();
  const phone = onPhone();
  return <DictationControl icon={phone ? withStroke(Icons.stella.X, PHONE.stroke) : Icons.stella.X} iconSize={phone ? PHONE.x : 16} color={look.controlIcon} hoverColor={c.textStrong} title={t("features.dictation.cancel")} label={t("features.dictation.cancel")} onPress={onClick} keepsKeyboard />;
});

const DictationControl = memo(function DictationControl({ icon, iconSize, color, hoverColor, fill, title, label, onPress, keepsKeyboard }: { icon: IconData; iconSize: number; color: string; hoverColor: string; fill?: string; title: string; label: string; onPress?: () => void; keepsKeyboard?: boolean }) {
  const tokens = useTokens();
  const look = useDictationLook();
  const size = onPhone() ? PHONE.control : CONTROL;
  return (
    <box role="button" focusable title={title} label={label} shrink={false} w={size} h={size} center radius={size / 2} fill={fill ?? look.control} hoverColor={hoverColor} motion={{ dur: 0.15, bounce: 0 }} focusRing={{ color: tokens.c.ring, width: 2, offset: 0 }} onPress={onPress} keepsKeyboard={keepsKeyboard && onPhone()}>
      <Icon icon={icon} size={iconSize} color={color} />
    </box>
  );
});

// All bars are three points wide and at least that tall. Two semicircles and
// two straight sides describe the same capsule (a circle on silent samples).
const barPath = (x: number, height: number): string => {
  const w = DICTATION_WAVEFORM_BAR_WIDTH;
  const r = w / 2;
  const side = height - w;
  return `M${x} ${(WAVEFORM_H - height) / 2 + r}a${r} ${r} 0 0 1 ${w} 0v${side}a${r} ${r} 0 0 1 ${-w} 0z`;
};

const DictationWaveform = memo(function DictationWaveform({ readLevel, color }: { readLevel: () => number; color: string }) {
  const readLevelRef = useRef(readLevel);
  readLevelRef.current = readLevel;
  const vectorEl = useRef<HostElement | null>(null);
  const [width, setWidth] = useState(0);
  const vector = useRef<HostElement | null>(null);

  useEffect(() => {
    if (width === 0) return;
    const wave = createDictationWaveformState();
    const maxHeight = WAVEFORM_H * WAVEFORM_FILL;
    const count = dictationWaveformBarCount(width);
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      stepDictationWaveform(wave, now, readLevelRef.current());
      const next: VectorPath[] = [];
      let solid = "";
      for (let age = 0; age < count; age += 1) {
        const offset = dictationWaveformOffset(wave, age);
        const x = width - offset - DICTATION_WAVEFORM_BAR_WIDTH;
        if (x + DICTATION_WAVEFORM_BAR_WIDTH <= 0) break;
        const bar = dictationWaveformBarLook(dictationWaveformLevel(wave, age) ?? 0, offset, width, maxHeight);
        if (bar.height <= 0 || bar.opacity <= 0) continue;
        const d = barPath(x, bar.height);
        // Unfaded bars share a fill and never overlap; one compound path draws
        // them without a separate shape for each bar on every display frame.
        if (bar.opacity === 1) solid += d;
        else next.push({ d, fill: color, opacity: bar.opacity });
      }
      if (solid) next.push({ d: solid, fill: color });
      vector.current?.set({ paths: next });
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [color, width]);

  return (
    <box grow={1} minW={0} h={WAVEFORM_H} clip={0} inert onSize={(r) => setWidth(Math.round(r.w))}>
      {width > 0 ? <vector ref={vector} w={width} h={WAVEFORM_H} viewBox={[width, WAVEFORM_H]} /> : null}
    </box>
  );
});
