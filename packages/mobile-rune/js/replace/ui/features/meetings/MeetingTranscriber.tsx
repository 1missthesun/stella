// Phone stand-in for `desktop-rune/ui/features/meetings/MeetingTranscriber.tsx`: meetings are
// recorded by the desktop engine (`window.desktop.meetings`), which the phone doesn't have, so
// nothing here transcribes and the desktop's meetings store stays out of the phone's bundle.

export function MeetingTranscriber(): null {
  return null;
}
