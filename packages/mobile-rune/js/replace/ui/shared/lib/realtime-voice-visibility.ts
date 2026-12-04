/// <reference path="../../../../natives.d.ts" />
// The phone's "Voice conversations" setting (packages/mobile's voice-visibility.ts): off until the
// person turns it on in Account, kept in the app's own storage. It shows the composer's live
// voice button; dictation works either way. The desktop keeps its setting in its model
// preferences file, which the phone doesn't have. Live voice needs a server with voice sessions
// (Stella's own, or a self-hosted one that says it has them) and the app's voice peer
// (ui/phone/voice; VoicePeer.swift / VoicePeer.kt).

import { useSyncExternalStore } from "react";
import { isPaidBillingPlan } from "@stella/contracts/billing-plans";
import { useAuthState } from "@/global/auth/BackendAuthProvider";
import { useBackendValue } from "@/platform/backend/use-backend-view";
import { uiState } from "@/platform/ui-state";
import { serverFeatureOn, useServerFeature } from "@/platform/backend/server-discovery";

const KEY = "stella-phone-voice-conversations";

const PEER = __native.env.platform === "ios" || __native.env.platform === "android";
const available = (): boolean => PEER && serverFeatureOn("realtimeVoice");

const listeners = new Set<() => void>();
let enabled = uiState.getItem(KEY) === "1";

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const read = () => enabled;

/** Whether the setting can show at all on this phone and server. */
export const useRealtimeVoiceAvailable = (): boolean => {
  const served = useServerFeature("realtimeVoice");
  return PEER && served;
};

export const loadRealtimeVoiceVisible = (): Promise<boolean> => Promise.resolve(realtimeVoiceVisible());

export const realtimeVoiceVisible = (): boolean => available() && enabled;

export const setRealtimeVoiceVisible = async (next: boolean): Promise<void> => {
  enabled = next;
  if (next) uiState.setItem(KEY, "1");
  else uiState.removeItem(KEY);
  for (const listener of listeners) listener();
};

export const useRealtimeVoiceVisible = (): boolean => {
  const on = useSyncExternalStore(subscribe, read, read);
  return useRealtimeVoiceAvailable() && on;
};

/** The setting itself, whether or not this phone can show it. */
export const useRealtimeVoiceSetting = (): boolean => useSyncExternalStore(subscribe, read, read);

/** Rune's phone voice peer uses the backend voice service, not a desktop provider key. */
export function useStellaLiveVoicePlan(): boolean {
  const { isAuthenticated } = useAuthState();
  const available = useRealtimeVoiceAvailable();
  const billing = useBackendValue("billing.status", isAuthenticated && available ? {} : "skip");
  return Boolean(billing && isPaidBillingPlan(billing.plan));
}

export function useRealtimeVoiceOffered(): boolean {
  const visible = useRealtimeVoiceVisible();
  const paid = useStellaLiveVoicePlan();
  return visible && paid;
}
