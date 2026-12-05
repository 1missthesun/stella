import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useT } from "@/shared/i18n";
import { Icon, Icons } from "../../../../../desktop-rune/ui/kit";
import { alpha } from "../../../../../desktop-rune/ui/theme";
import type { Loop } from "../../../../../desktop-rune/host/rune-jsx/props";
import { glyph } from "../../icons";
import { rt, Button, haptic } from "../../kit";
import { Actions, Card, CARD_TEXT, SettledCard, useOnboardingColors } from "../card";
import { useAppVisible } from "../use-app-visible";
import { AUTO_ADVANCE_HOLD_MS, CHAPTERS, chapterDuration, chapterKey, chapterStartAt, type ChapterSpec } from "./chapters";
import { MiniAssistantBubble, MiniComposer, MiniConfirm, MiniReceipt, MiniUserBubble, MiniWorking, SOFT } from "./MiniChat";
import { ChapterScene } from "./scenes";
import { useChoreography } from "./use-choreography";

const STAGE_HEIGHT = 344;
const FADE = (dur: number) => ({ opacity: 0, dur, bounce: 0 });

type Phase = "poster" | "playing" | "ended";

export function ShowcaseCard({ active, answered, onScreen, onContinue }: { active: boolean; answered: boolean; onScreen: boolean; onContinue: () => void }) {
  const t = useT();
  const c = useOnboardingColors();
  const appVisible = useAppVisible();
  const [chapterIndex, setChapterIndex] = useState(0);
  const [playNonce, setPlayNonce] = useState(0);
  const [phase, setPhase] = useState<Phase>("poster");
  const [played, setPlayed] = useState<ReadonlySet<string>>(() => new Set());
  const advanceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const playing = active && onScreen && appVisible && phase === "playing";

  const clearAdvance = useCallback(() => {
    if (advanceRef.current) clearTimeout(advanceRef.current);
    advanceRef.current = null;
  }, []);
  useEffect(() => clearAdvance, [clearAdvance]);

  const handleDone = useCallback(
    (index: number) => {
      const chapter = CHAPTERS[index]!;
      setPlayed((previous) => (previous.has(chapter.id) ? previous : new Set(previous).add(chapter.id)));
      setPhase("ended");
      if (index >= CHAPTERS.length - 1) return;
      clearAdvance();
      advanceRef.current = setTimeout(() => {
        advanceRef.current = null;
        setPhase("poster");
        setChapterIndex(index + 1);
      }, AUTO_ADVANCE_HOLD_MS);
    },
    [clearAdvance],
  );

  const showChapter = (index: number) => {
    haptic("selection");
    clearAdvance();
    setPhase("poster");
    setChapterIndex(index);
    setPlayNonce((nonce) => nonce + 1);
  };

  const play = () => {
    haptic("selection");
    clearAdvance();
    if (phase === "ended") setPlayNonce((nonce) => nonce + 1);
    setPhase("playing");
  };

  if (answered) {
    return <SettledCard icon={glyph("play")} title={t("mobile.onboarding.showcase.settledTitle")} description={CHAPTERS.map((chapter) => t(chapterKey(chapter.id, "word"))).join(" · ")} />;
  }

  const chapter = CHAPTERS[chapterIndex]!;
  const runKey = `${chapter.id}:${playNonce}`;

  return (
    <Card>
      <row w="full" align="center" gap={10}>
        <text key={`title:${chapter.id}`} {...CARD_TEXT.title} color={c.text} grow={1} minW={0} enter={FADE(0.26)}>
          {t(chapterKey(chapter.id, "title"))}
        </text>
        <box w={30} h={30}>
          {phase === "ended" ? (
            <box
              id="phone-onboarding-showcase-replay"
              role="button"
              label={t("mobile.onboarding.showcase.replay")}
              w={30}
              h={30}
              radius={15}
              center
              fill={c.card}
              border={c.border}
              borderWidth={0.5}
              shadows={[{ x: 0, y: 2, blur: 6, color: alpha("#000000", 0.08) }]}
              pressScale={0.88}
              enter={{ opacity: 0, scale: 0.4, dur: 0.3, bounce: 0.2 }}
              exit={FADE(0.12)}
              onPress={play}
            >
              <Icon icon={Icons.stella.RotateCcw} size={13} color={c.text} />
            </box>
          ) : null}
        </box>
      </row>

      <box w="full" h={STAGE_HEIGHT}>
        <col w="full" h="full" radius={20} clip={20} fill={c.background} border={c.border} borderWidth={0.5} inert>
          <Chapter key={runKey} spec={chapter} playing={playing} onDone={() => handleDone(chapterIndex)} />
        </col>
        {phase === "poster" ? (
          <col absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} radius={20} clip={20} fill={alpha(c.background, 0.16)} align="center" justify="end" pb={64} enter={FADE(0.2)} exit={FADE(0.16)}>
            <box
              id="phone-onboarding-showcase-play"
              role="button"
              label={t("mobile.onboarding.showcase.play")}
              focusable={active}
              w={56}
              h={56}
              radius={28}
              center
              pl={3}
              fill={alpha(c.text, 0.92)}
              shadows={[{ x: 0, y: 6, blur: 14, color: alpha("#000000", 0.25) }]}
              opacity={active ? 1 : 0.5}
              pressScale={0.9}
              onPress={active ? play : undefined}
            >
              <Icon icon={glyph("play")} size={22} color={c.background} />
            </box>
          </col>
        ) : null}
      </box>

      <row w="full" gap={6} role="tablist" label={t("mobile.onboarding.showcase.tablist")}>
        {CHAPTERS.map((spec, index) => (
          <ChapterTab
            key={spec.id}
            label={t(chapterKey(spec.id, "word"))}
            active={index === chapterIndex}
            complete={played.has(spec.id)}
            durationMs={chapterDuration(spec)}
            playing={playing}
            runKey={runKey}
            onPress={() => showChapter(index)}
          />
        ))}
      </row>

      <text key={`caption:${chapter.id}`} {...CARD_TEXT.body} color={c.textMuted} enter={FADE(0.3)}>
        {t(chapterKey(chapter.id, "caption"))}
      </text>

      <Actions>
        <Button variant="primary" grow id="phone-onboarding-showcase-continue" label={t("mobile.common.continue")} onPress={onContinue} disabled={!active} />
      </Actions>
    </Card>
  );
}

function Chapter({ spec, playing, onDone }: { spec: ChapterSpec; playing: boolean; onDone: () => void }) {
  const t = useT();
  const has = useChoreography({ cues: spec.cues, playing, startAt: chapterStartAt(spec), onDone });
  const ct = (field: string) => t(chapterKey(spec.id, field));
  const prompt = ct("prompt");
  const workingUntil = spec.workingUntil ?? spec.receipts[0]?.cue ?? "reply";

  const pressed = spec.confirm ? has("confirm-press") : false;
  const pressedRef = useRef(pressed);
  useEffect(() => {
    if (pressed && !pressedRef.current && playing) haptic("selection");
    pressedRef.current = pressed;
  }, [pressed, playing]);

  const parts = spec.order.map((part) => {
    switch (part) {
      case "scene":
        return has("scene") ? <ChapterScene key="scene" id={spec.id} has={has} /> : null;
      case "confirm":
        return spec.confirm && has(spec.confirm.cue) ? (
          <MiniConfirm key="confirm" title={ct("confirmTitle")} detail={ct("confirmDetail")} amount={ct("amount")} action={ct("confirm")} doneLabel={ct("confirmed")} pressed={pressed} done={has(spec.confirm.doneCue)} />
        ) : null;
      case "receipts": {
        const opening = spec.receipts[0]?.cue;
        if (!opening || !has(opening)) return null;
        return spec.receipts.map((receipt) => <MiniReceipt key={receipt.cue} icon={receipt.icon} label={ct(receipt.key)} done={has(`${receipt.cue}-done`)} shown={has(receipt.cue)} />);
      }
      case "reply":
        return has("reply") ? <MiniAssistantBubble key="reply">{ct("reply")}</MiniAssistantBubble> : null;
    }
  });

  return (
    <col w="full" h="full" enter={FADE(0.22)}>
      <ThreadStage>
        {has("send") ? <MiniUserBubble>{prompt}</MiniUserBubble> : null}
        {parts}
        {has("working") && !has(workingUntil) ? <MiniWorking label={ct("working")} animating={playing} /> : null}
      </ThreadStage>
      <MiniComposer text={prompt} placeholder={t("mobile.onboarding.showcase.placeholder")} sent={has("send")} />
    </col>
  );
}

/** The demo's thread, panned up as it outgrows the stage so the newest line stays in view. */
function ThreadStage({ children }: { children: ReactNode }) {
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const overflow = Math.max(0, content - viewport);
  return (
    <col w="full" grow={1} minH={0} clip={0} onSize={(size) => setViewport(size.h)}>
      <col w="full" gap={7} px={10} pt={10} y={-overflow} motion={SOFT} onSize={(size) => setContent(size.h)}>
        {children}
      </col>
    </col>
  );
}

type Segment = { id: number; from: number };

/**
 * A chapter tab whose track fills over the chapter's length while it plays: a full-width fill
 * slid left by what is still to play, then slid back by a one-shot linear loop over that time.
 */
function ChapterTab({ label, active, complete, durationMs, playing, runKey, onPress }: { label: string; active: boolean; complete: boolean; durationMs: number; playing: boolean; runKey: string; onPress: () => void }) {
  const c = useOnboardingColors();
  const [width, setWidth] = useState(0);
  const [progress, setProgress] = useState(complete ? 1 : 0);
  const [segment, setSegment] = useState<Segment | null>(null);
  const progressRef = useRef(progress);
  const runRef = useRef(runKey);

  if (runRef.current !== runKey) {
    runRef.current = runKey;
    if (active) {
      progressRef.current = 0;
      if (progress !== 0) setProgress(0);
    }
  }

  const running = active && playing;
  useEffect(() => {
    if (!running) return;
    const startedAt = performance.now();
    const from = progressRef.current;
    setSegment((previous) => ({ id: (previous?.id ?? 0) + 1, from }));
    return () => {
      setSegment(null);
      if (runRef.current !== runKey) return;
      const next = Math.min(1, from + (performance.now() - startedAt) / Math.max(1, durationMs));
      progressRef.current = next;
      setProgress(next);
    };
  }, [running, runKey, durationMs]);

  const shown = active ? (segment ? segment.from : progress) : complete ? 1 : 0;
  const rest = (1 - shown) * width;
  const loop = useMemo<Loop | undefined>(
    () =>
      segment && width > 0
        ? { kind: "sequence", period: Math.max(0.01, ((1 - segment.from) * durationMs) / 1000), times: 1, ease: "linear", frames: [{ at: 0, x: 0 }, { at: 1, x: (1 - segment.from) * width }] }
        : undefined,
    [segment, width, durationMs],
  );

  return (
    <col role="tab" label={label} selected={active} grow={1} basis={0} minW={0} gap={6} pt={2} pressScale={0.94} onPress={onPress}>
      <text {...rt(12, active ? 600 : 500, -0.1)} color={active ? c.text : complete ? c.textMuted : alpha(c.textMuted, 0.8)} textAlign="center" maxLines={1}>
        {label}
      </text>
      <box w="full" h={3} radius={1.5} clip={1.5} fill={c.muted} onSize={(size) => setWidth(size.w)}>
        <box key={segment ? `run:${segment.id}` : "still"} w="full" h={3} radius={1.5} fill={active ? c.accent : c.textWeaker} x={-rest} motion={segment ? undefined : { dur: 0.24, bounce: 0 }} loop={loop} />
      </box>
    </col>
  );
}
