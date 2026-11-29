// The composer's live voice button. On a computer it turns the desktop's voice runtime on and
// off (desktop-ui's VoiceRuntimeRoot, through electronAPI.voice); the phone opens its own voice
// screen instead (mobile-rune/js/replace/ui/chat/realtime-voice-toggle.ts).

import { useUiState } from "@/context/ui-state";

export function useRealtimeVoiceToggle(_conversationId: string | null): { active: boolean; toggle: () => void } {
  const { state } = useUiState();
  return { active: Boolean(state.isVoiceRtcActive), toggle: () => window.electronAPI?.voice?.toggleRtc?.() };
}
