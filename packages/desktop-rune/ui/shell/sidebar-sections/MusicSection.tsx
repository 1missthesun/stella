import { memo, useCallback, useEffect, useRef, useState } from "react";
import { MUSIC_GENRES, type MusicGenre } from "@/features/music/genres";
import { MusicField, type MusicClock } from "@/features/music/MusicField";
import { music, useMusic, type MusicProblem, type MusicSong } from "@/features/music/music-store";
import { planUsageDialog } from "@/global/billing/plan-usage-dialog-store";
import { useDocumentVisible } from "@/shared/hooks/use-document-visible";
import { useT } from "@/shared/i18n";
import { openSignInDialogFrom } from "@/global/auth/sign-in-from";
import { useReducedMotion } from "@/shared/lib/interface-preferences";
import { useMediaSession } from "@/shell/media-session";
import { Button, Icon, Icons, TextField, useRetainedSurfaceActive, useSurfaceCovered, type IconData } from "../../kit";
import { derive, mixOklch, useTokens } from "../../theme";

const TNUM = "'tnum' 1";
const FIELD_H = 200;
const POLL_MS = 250;

const SKIP_ICON: IconData = {
  name: "stella/SkipForward",
  view: 24,
  body: '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 5.6v12.8c0 .8.9 1.3 1.6.9l9-6.4a1.1 1.1 0 0 0 0-1.8l-9-6.4C6.9 4.3 6 4.8 6 5.6ZM19 5v14"></path></g>',
};

const useMusicLook = () =>
  derive(useTokens(), "music:section", (k) => ({
    strong: k.c.textStrong,
    base: k.c.textBase,
    weak: k.c.textWeak,
    field: mixOklch(k.c.textStrong, 78, "transparent"),
    ground: k.c.background,
    track: mixOklch(k.c.textBase, 14, "transparent"),
    chipOn: mixOklch(k.c.foreground, 9, "transparent"),
    chipHover: mixOklch(k.c.foreground, 5, "transparent"),
    control: mixOklch(k.c.foreground, 7, "transparent"),
    primary: k.c.primary,
    primaryFg: k.c.primaryForeground,
    ring: k.c.ring,
    rule: mixOklch(k.c.textBase, 10, "transparent"),
  }));

const clockTime = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * The built-in Music app: pick a genre and songs keep coming (each made by Stella's music model
 * while the one before plays), steer them with one hint, and watch them move in the field above.
 * Signed out it shows the whole player and asks for a sign-in only when a genre is picked.
 */
export function MusicSection({ active }: { active: boolean }) {
  const t = useT();
  const look = useMusicLook();
  const state = useMusic();
  // Each hook runs on every render; only then are they combined.
  const retained = useRetainedSurfaceActive();
  const covered = useSurfaceCovered();
  const documentVisible = useDocumentVisible();
  const shown = retained && active && !covered && documentVisible;
  const reducedMotion = useReducedMotion();
  const clock = useRef<MusicClock>({ time: 0, at: 0, playing: false });
  const [time, setTime] = useState(0);
  const current = state.current;
  const audioId = current ? `music-player-${current.id}` : null;

  // Follow the engine's player: the field's clock, the time label, and the end of the song.
  useEffect(() => {
    if (!audioId || !current) return;
    clock.current = { time: 0, at: performance.now(), playing: false };
    setTime(0);
    let stopped = false;
    let endedOnce = false;
    const tick = async () => {
      try {
        const s = await stella.engine.media.state(audioId);
        if (stopped) return;
        clock.current = { time: s.time, at: performance.now(), playing: s.playing };
        setTime(s.time);
        // The end comes from the media session (pushed on the phone, even locked); this only catches errors.
        if (!endedOnce && s.error) {
          endedOnce = true;
          music.playbackFailed();
        }
      } catch {
        // The player is still loading.
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [audioId, current]);

  // Play and pause follow the store.
  useEffect(() => {
    if (!audioId) return;
    const media = stella.engine.media;
    void (state.playing ? media.play(audioId) : media.pause(audioId)).catch(() => undefined);
  }, [audioId, state.playing]);

  // The system's media controls (lock screen, headphones) and the end of each song.
  const ended = useCallback(() => music.ended(), []);
  const next = useCallback(() => music.skip(), []);
  const paused = useCallback(() => music.followPlayer(false), []);
  const resumed = useCallback(() => music.followPlayer(true), []);
  useMediaSession(audioId, { onEnded: ended, onNext: next, onPause: paused, onPlay: resumed });
  const nowPlaying = current
    ? { title: current.steer ? `${t(`music.genres.${current.genre}`)} · ${current.steer}` : t(`music.genres.${current.genre}`), artist: "Stella Music", album: t(`music.genres.${current.genre}`) }
    : undefined;

  const duration = current?.duration ?? 0;
  const progress = duration > 0 ? Math.min(1, time / duration) : 0;

  return (
    <col id="music-section" grow={1} minH={0} w="full" scrollY>
      <col w="full" maxW={680} selfAlign="center" px={28} pt={16} pb={40} gap={24}>
        <col w="full" gap={18}>
          <MusicField
            envelope={current ? current.envelope ?? null : undefined}
            clock={clock}
            live={shown && !reducedMotion}
            playing={state.playing}
            color={look.field}
            ground={look.ground}
            height={FIELD_H}
          />
          <NowPlaying song={current} genre={state.genre} making={state.next?.state === "making"} waiting={state.advanceWhenReady} problem={state.problem} />
          {current ? (
            <col w="full" gap={6}>
              <box w="full" h={2} radius={1} fill={look.track} clip={0}>
                <box absolute={{ left: 0, top: 0, bottom: 0 }} w={`${progress * 100}%`} fill={look.strong} instant />
              </box>
              <row w="full" justify="between">
                <text size={12} features={TNUM} color={look.weak}>{clockTime(time)}</text>
                <text size={12} features={TNUM} color={look.weak}>{duration > 0 ? clockTime(duration) : ""}</text>
              </row>
            </col>
          ) : null}
          <Transport hasSong={current !== null} playing={state.playing} canStart={state.genre !== null} />
          {state.problem ? <ProblemRow problem={state.problem} /> : null}
        </col>
        <GenrePicker selected={state.genre} />
        <SteerField steer={state.steer} />
        {state.recent.length > 0 ? <Recent songs={state.recent} /> : null}
      </col>
      {current?.src ? <audio key={current.id} id={audioId!} src={current.src} autoplay={state.playing} nowPlaying={nowPlaying} w={0} h={0} /> : null}
    </col>
  );
}

const genreLabel = (t: ReturnType<typeof useT>, genre: MusicGenre) => t(`music.genres.${genre}`);

const NowPlaying = memo(function NowPlaying({ song, genre, making, waiting, problem }: { song: MusicSong | null; genre: MusicGenre | null; making: boolean; waiting: boolean; problem: MusicProblem | null }) {
  const t = useT();
  const look = useMusicLook();
  const title = song ? genreLabel(t, song.genre) : genre ? genreLabel(t, genre) : t("music.title");
  const line = problem
    ? null
    : !song
      ? making
        ? t("music.makingFirst")
        : genre
          ? null
          : t("music.pickGenre")
      : waiting && making
        ? t("music.makingNext")
        : song.steer || null;
  return (
    <col w="full" gap={4}>
      <text id="music-now-title" size={26} weight={650} lineHeight={32} tracking={-0.3} color={look.strong} truncate>
        {title}
      </text>
      {line ? (
        <text id="music-now-line" size={14} lineHeight={20} color={look.weak} truncate role="status">
          {line}
        </text>
      ) : null}
    </col>
  );
});

function RoundButton({ id, icon, label, size, primary, disabled, onPress }: { id: string; icon: IconData; label: string; size: number; primary?: boolean; disabled?: boolean; onPress: () => void }) {
  const look = useMusicLook();
  return (
    <box
      id={id}
      role="button"
      label={label}
      title={label}
      focusable
      disabled={disabled}
      w={size}
      h={size}
      center
      radius={size / 2}
      fill={primary ? look.primary : look.control}
      pressScale={0.96}
      opacity={disabled ? 0.4 : 1}
      focusRing={{ color: look.ring, width: 2, offset: 2 }}
      motion={{ dur: 0.15, bounce: 0 }}
      onPress={disabled ? undefined : onPress}
    >
      <Icon icon={icon} size={Math.round(size * 0.4)} color={primary ? look.primaryFg : look.strong} />
    </box>
  );
}

const Transport = memo(function Transport({ hasSong, playing, canStart }: { hasSong: boolean; playing: boolean; canStart: boolean }) {
  const t = useT();
  const toggle = useCallback(() => music.toggle(), []);
  const skip = useCallback(() => music.skip(), []);
  return (
    <row w="full" justify="center" align="center" gap={18}>
      {/* Balances the skip button, so play sits in the middle. */}
      <box w={40} h={40} />
      <RoundButton id="music-play" icon={playing && hasSong ? Icons.stella.Pause : Icons.stella.Play} label={playing && hasSong ? t("music.pause") : t("music.play")} size={56} primary disabled={!hasSong && !canStart} onPress={toggle} />
      <RoundButton id="music-skip" icon={SKIP_ICON} label={t("music.skip")} size={40} disabled={!hasSong} onPress={skip} />
    </row>
  );
});

function ProblemRow({ problem }: { problem: MusicProblem }) {
  const t = useT();
  const look = useMusicLook();
  const content =
    problem.kind === "sign-in"
      ? { text: t("music.problem.signIn"), action: t("common.signIn"), run: () => openSignInDialogFrom("capability") }
      : problem.kind === "plan"
        ? { text: t("music.problem.plan"), action: t("music.problem.seePlans"), run: () => planUsageDialog.openPlans() }
        : problem.kind === "limit"
          ? { text: problem.message || t("music.problem.limit"), action: t("music.problem.seePlans"), run: () => planUsageDialog.openPlans() }
          : { text: t("music.problem.failed"), action: t("music.problem.retry"), run: () => music.retry() };
  return (
    <col id="music-problem" w="full" align="center" gap={12} role="alert">
      <text size={14} lineHeight={20} color={look.base} textAlign="center" balance>
        {content.text}
      </text>
      <Button id="music-problem-action" variant={problem.kind === "failed" ? "secondary" : "primary"} onPress={content.run}>
        {content.action}
      </Button>
    </col>
  );
}

const GenrePicker = memo(function GenrePicker({ selected }: { selected: MusicGenre | null }) {
  const t = useT();
  const look = useMusicLook();
  return (
    <col w="full" gap={12}>
      <text size={13} weight={600} color={look.weak}>
        {t("music.genresHeading")}
      </text>
      <row id="music-genres" w="full" wrap gap={6} rowGap={6} focusGroup>
        {MUSIC_GENRES.map((genre) => {
          const on = genre === selected;
          return (
            <box
              key={genre}
              id={`music-genre-${genre}`}
              role="button"
              checked={on}
              focusable
              h={34}
              px={14}
              center
              radius={17}
              fill={on ? look.chipOn : undefined}
              hover={on ? undefined : look.chipHover}
              focusRing={{ color: look.ring, width: 2, offset: 1 }}
              motion={{ dur: 0.15, bounce: 0 }}
              onPress={() => music.choose(genre)}
            >
              <text size={14} weight={on ? 600 : 500} color={on ? look.strong : look.base} nowrap>
                {genreLabel(t, genre)}
              </text>
            </box>
          );
        })}
      </row>
    </col>
  );
});

const SteerField = memo(function SteerField({ steer }: { steer: string }) {
  const t = useT();
  const [value, setValue] = useState(steer);
  useEffect(() => setValue(steer), [steer]);
  return (
    <col id="music-steer" w="full">
      <TextField id="music-steer-input" value={value} label={t("music.steerLabel")} placeholder={t("music.steerPlaceholder")} onValueChange={setValue} onSubmit={(text) => music.steer(text)} />
    </col>
  );
});

const Recent = memo(function Recent({ songs }: { songs: MusicSong[] }) {
  const t = useT();
  const look = useMusicLook();
  return (
    <col id="music-recent" w="full" gap={6}>
      <text size={13} weight={600} color={look.weak}>
        {t("music.recent")}
      </text>
      <col w="full">
        {songs.map((song, index) => (
          <row
            key={song.id}
            id={`music-recent-${index}`}
            role="button"
            focusable
            w="full"
            h={44}
            align="center"
            gap={12}
            px={4}
            radius={8}
            hover={look.chipHover}
            borderSides={index === 0 ? undefined : [1, 0, 0, 0]}
            border={look.rule}
            onPress={() => music.replay(song.id)}
          >
            <Icon icon={Icons.stella.Play} size={14} color={look.weak} />
            <text size={14} weight={500} color={look.strong} nowrap>
              {genreLabel(t, song.genre)}
            </text>
            <text grow={1} minW={0} size={14} color={look.weak} truncate>
              {song.steer}
            </text>
            <text size={12} features={TNUM} color={look.weak} nowrap>
              {song.duration ? clockTime(song.duration) : ""}
            </text>
          </row>
        ))}
      </col>
    </col>
  );
});
