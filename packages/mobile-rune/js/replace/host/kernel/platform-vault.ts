// The phone's stand-in for the desktop kernel's platform vault (desktop-rune host/kernel/platform-vault.ts),
// which holds the desktop process's services (windows, tray, launcher, local owner server) across host
// swaps. The phone runs none of those: its DOM layer (host/dom) only needs the audio hooks, which play
// through the app (js/replace/host/platform/audio-player.ts).
import { audioDevices, playAudioFile } from "../platform/audio-player";

export type AudioPlaybackHandle = {
  readonly elapsedSeconds: number;
  readonly finished: Promise<"ended" | "stopped" | "failed">;
  readonly playing: Promise<boolean>;
  setVolume(volume: number): void;
  setOutput(deviceId: string | null): void;
  pause(): void;
  resume(): void;
  stop(): void;
};

export type AudioDeviceLike = {
  deviceId: string;
  kind: "audioinput" | "audiooutput";
  label: string;
  groupId: string;
};

export const audioHooks = {
  audioDevices: (): Promise<AudioDeviceLike[]> => audioDevices(),
  playAudioFile: (file: string, options: { volume: number; deviceId: string | null }): AudioPlaybackHandle | null => {
    const playback = playAudioFile(file, options);
    if (!playback) return null;
    return {
      get elapsedSeconds() {
        return playback.position();
      },
      finished: playback.done.then((end) => (end === "error" ? "failed" : end)),
      playing: Promise.resolve(true),
      setVolume: (volume) => playback.setVolume(volume),
      setOutput: () => {},
      pause: () => playback.pause(),
      resume: () => playback.resume(),
      stop: () => playback.stop(),
    };
  },
};
