// Whether the live voice screen is up, and for which chat. The composer's voice button opens it
// (js/replace/ui/chat/realtime-voice-toggle.ts); VoiceScreen.tsx shows it and runs the call.

import { useSyncExternalStore } from "react";

export type PhoneVoiceCall = { conversationId: string; key: number };

let call: PhoneVoiceCall | null = null;
let nextKey = 1;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const read = () => call;

export const phoneVoice = {
  open(conversationId: string) {
    if (call) return;
    call = { conversationId, key: nextKey++ };
    emit();
  },
  close() {
    if (!call) return;
    call = null;
    emit();
  },
  current: read,
};

export const usePhoneVoiceCall = (): PhoneVoiceCall | null => useSyncExternalStore(subscribe, read, read);
