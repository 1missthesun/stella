import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { Text } from "./Text";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { LinearGradient } from "expo-linear-gradient";
import { Icon } from "./Icon";
import { useColors } from "../theme/theme-context";
import { fonts } from "../theme/fonts";
import {
  configurePlaybackAudioSession,
  createPlaybackSessionHold,
} from "../lib/mobile-audio-session";

type AudioPlayerViewProps = {
  uri: string;
  /** Starts over at the end. */
  loop?: boolean;
  /** Shown above the timeline. */
  title?: string;
  /** In a View's flow: no artwork, no page padding. */
  inline?: boolean;
};

const SKIP_SECONDS = 15;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const formatTime = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const paddedSecs = String(secs).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${paddedSecs}`
    : `${minutes}:${paddedSecs}`;
};

export function AudioPlayerView({ uri, loop = false, title, inline = false }: AudioPlayerViewProps) {
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const player = useAudioPlayer(
    { uri },
    { updateInterval: 200, keepAudioSessionActive: true },
  );
  const status = useAudioPlayerStatus(player);

  useEffect(() => {
    player.loop = loop;
  }, [player, loop]);
  const session = useMemo(() => createPlaybackSessionHold(), []);

  useEffect(() => () => session.release(), [session]);

  useEffect(() => {
    if (status.didJustFinish) session.release();
  }, [session, status.didJustFinish]);

  useEffect(() => {
    void configurePlaybackAudioSession().catch(() => undefined);
  }, []);

  const duration =
    Number.isFinite(status.duration) && status.duration > 0
      ? status.duration
      : 0;
  const seekable = status.isLoaded && duration > 0;

  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const position = clamp(scrubTime ?? status.currentTime, 0, duration || 0);
  const progress = duration > 0 ? position / duration : 0;

  const trackWidthRef = useRef(0);
  const durationRef = useRef(0);
  const seekableRef = useRef(false);
  const playRequestRef = useRef(0);
  durationRef.current = duration;
  seekableRef.current = seekable;

  const onTrackLayout = useCallback((event: LayoutChangeEvent) => {
    trackWidthRef.current = event.nativeEvent.layout.width;
  }, []);

  const seekTo = useCallback(
    (seconds: number) => {
      void player
        .seekTo(clamp(seconds, 0, durationRef.current))
        .catch(() => undefined);
    },
    [player],
  );

  const panResponder = useMemo(() => {
    const timeAt = (locationX: number) =>
      clamp(locationX / (trackWidthRef.current || 1), 0, 1) *
      durationRef.current;

    return PanResponder.create({
      onStartShouldSetPanResponder: () => seekableRef.current,
      onMoveShouldSetPanResponder: () => seekableRef.current,
      onPanResponderGrant: (event) => {
        setScrubTime(timeAt(event.nativeEvent.locationX));
      },
      onPanResponderMove: (event) => {
        setScrubTime(timeAt(event.nativeEvent.locationX));
      },
      onPanResponderRelease: (event) => {
        const target = timeAt(event.nativeEvent.locationX);
        setScrubTime(target);
        void player
          .seekTo(clamp(target, 0, durationRef.current))
          .catch(() => undefined)
          .finally(() => setScrubTime(null));
      },
      onPanResponderTerminate: () => setScrubTime(null),
    });
  }, [player]);

  const togglePlayback = useCallback(async () => {
    if (status.playing) {
      playRequestRef.current += 1;
      player.pause();
      session.release();
      return;
    }
    if (duration > 0 && status.currentTime >= duration - 0.25) {
      seekTo(0);
    }
    const request = ++playRequestRef.current;
    const ready = await session.acquire();
    if (ready && request === playRequestRef.current) {
      player.play();
    }
  }, [duration, player, seekTo, session, status.currentTime, status.playing]);

  const skip = useCallback(
    (delta: number) => seekTo((scrubTime ?? status.currentTime) + delta),
    [scrubTime, seekTo, status.currentTime],
  );

  const remaining = duration > 0 ? duration - position : 0;

  return (
    <View style={inline ? styles.inlineRoot : styles.root}>
      <View style={[styles.card, inline && styles.inlineCard]}>
        {inline ? null : (
          <LinearGradient
            colors={[colors.backgroundStrong, colors.muted]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.artwork}
          >
            <Icon name="waveform" size={72} color={colors.textMuted} />
          </LinearGradient>
        )}
        {title ? (
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
        ) : null}

        <View style={styles.scrubber}>
          <View
            style={styles.track}
            onLayout={onTrackLayout}
            hitSlop={{ bottom: 14, top: 14 }}
            accessibilityRole="adjustable"
            accessibilityLabel="Playback position"
            accessibilityValue={{
              min: 0,
              max: Math.round(duration),
              now: Math.round(position),
              text: `${formatTime(position)} of ${formatTime(duration)}`,
            }}
            {...panResponder.panHandlers}
          >
            <View style={styles.trackGroove} pointerEvents="none">
              <View
                style={[styles.trackFill, { width: `${progress * 100}%` }]}
              />
            </View>
            <View
              style={[styles.knob, { left: `${progress * 100}%` }]}
              pointerEvents="none"
            />
          </View>
          <View style={styles.times}>
            <Text style={styles.time} maxFontSizeMultiplier={1.2}>
              {formatTime(position)}
            </Text>
            <Text style={styles.time} maxFontSizeMultiplier={1.2}>
              {duration > 0 ? `-${formatTime(remaining)}` : "--:--"}
            </Text>
          </View>
        </View>

        <View style={styles.transport}>
          <Pressable
            onPress={() => skip(-SKIP_SECONDS)}
            disabled={!seekable}
            accessibilityRole="button"
            accessibilityLabel={`Back ${SKIP_SECONDS} seconds`}
            hitSlop={12}
            style={({ pressed }) => [
              styles.skipButton,
              pressed && styles.pressed,
              !seekable && styles.disabled,
            ]}
          >
            <Icon name="rewind-15" size={28} color={colors.text} />
          </Pressable>

          <Pressable
            onPress={togglePlayback}
            disabled={!status.isLoaded}
            accessibilityRole="button"
            accessibilityLabel={status.playing ? "Pause" : "Play"}
            style={({ pressed }) => [
              styles.playButton,
              pressed && styles.pressed,
            ]}
          >
            {status.isLoaded ? (
              <Icon
                name={status.playing ? "pause" : "play"}
                size={30}
                color={colors.accentForeground}
                style={status.playing ? undefined : styles.playGlyph}
              />
            ) : (
              <ActivityIndicator color={colors.accentForeground} />
            )}
          </Pressable>

          <Pressable
            onPress={() => skip(SKIP_SECONDS)}
            disabled={!seekable}
            accessibilityRole="button"
            accessibilityLabel={`Forward ${SKIP_SECONDS} seconds`}
            hitSlop={12}
            style={({ pressed }) => [
              styles.skipButton,
              pressed && styles.pressed,
              !seekable && styles.disabled,
            ]}
          >
            <Icon name="forward-15" size={28} color={colors.text} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const KNOB_SIZE = 14;

const makeStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    root: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
      justifyContent: "center",
      padding: 24,
    },
    inlineRoot: {
      alignSelf: "stretch",
    },
    inlineCard: {
      gap: 14,
      maxWidth: undefined,
      paddingHorizontal: 18,
      paddingVertical: 18,
      borderRadius: 18,
    },
    title: {
      alignSelf: "stretch",
      color: colors.text,
      fontFamily: fonts.sans.semiBold,
      fontSize: 15,
    },
    card: {
      alignItems: "center",
      alignSelf: "stretch",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 28,
      borderWidth: StyleSheet.hairlineWidth,
      gap: 24,
      maxWidth: 420,
      paddingHorizontal: 24,
      paddingVertical: 32,
      width: "100%",
    },
    artwork: {
      alignItems: "center",
      aspectRatio: 1,
      borderColor: colors.borderWeak,
      borderRadius: 24,
      borderWidth: StyleSheet.hairlineWidth,
      justifyContent: "center",
      maxWidth: 200,
      width: "62%",
    },
    scrubber: {
      alignSelf: "stretch",
      gap: 8,
    },
    track: {
      height: KNOB_SIZE,
      justifyContent: "center",
    },
    trackGroove: {
      backgroundColor: colors.muted,
      borderRadius: 2,
      height: 4,
      overflow: "hidden",
    },
    trackFill: {
      backgroundColor: colors.accent,
      height: "100%",
    },
    knob: {
      backgroundColor: colors.accent,
      borderRadius: KNOB_SIZE / 2,
      height: KNOB_SIZE,
      marginLeft: -KNOB_SIZE / 2,
      position: "absolute",
      width: KNOB_SIZE,
    },
    times: {
      flexDirection: "row",
      justifyContent: "space-between",
    },
    time: {
      color: colors.textMuted,
      fontFamily: fonts.mono.regular,
      fontSize: 12,
      fontVariant: ["tabular-nums"],
    },
    transport: {
      alignItems: "center",
      flexDirection: "row",
      gap: 28,
      justifyContent: "center",
    },
    skipButton: {
      alignItems: "center",
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    playButton: {
      alignItems: "center",
      backgroundColor: colors.accent,
      borderRadius: 36,
      height: 72,
      justifyContent: "center",
      width: 72,
    },
    playGlyph: {
      marginLeft: 3,
    },
    pressed: {
      opacity: 0.6,
    },
    disabled: {
      opacity: 0.35,
    },
  });
