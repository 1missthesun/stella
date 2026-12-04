/// <reference path="../../js/natives.d.ts" />
// The car screen's list and voice screen (ios/StellaRune/CarPlay.swift): what the rows say, taps
// on them, and whether a car is connected. iOS only; Android has no car screen here.

import { useEffect, useRef, useState } from "react";
import { onPhoneEvent, phonePost, phoneRequest } from "../native/app";

export type CarPlayIcon = "mic" | "waveform" | "thinking" | "speaker" | "replay" | "person";

export type CarPlayRow = {
  id: string;
  title: string;
  detail?: string;
  icon?: CarPlayIcon;
  playing?: boolean;
  enabled?: boolean;
};

export type CarPlaySection = { header?: string; rows: CarPlayRow[] };

export type CarPlayVoiceAction = "send" | "cancel" | "dismissed";

type CarPlayEvent =
  | { kind: "connection"; connected: boolean }
  | { kind: "row"; id: string }
  | { kind: "voice"; action: CarPlayVoiceAction };

export const carPlaySupported = (): boolean => typeof __native !== "undefined" && __native.env.platform === "ios";

export const carPlayNative = {
  setHome: (sections: CarPlaySection[]) => phonePost({ cmd: "carplay.home", sections }),
  setVoiceControl: (state: "listening" | null) => phonePost({ cmd: "carplay.voice", state }),
  setBackgroundActivity: (hold: boolean) => phonePost({ cmd: "carplay.hold", hold }),
  ready: (on: boolean) => phonePost({ cmd: on ? "carplay.ready" : "carplay.unready" }),
};

/** Whether a car screen shows Stella now (its scene connected). */
export function useCarPlayConnected(): boolean {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!carPlaySupported()) return;
    let live = true;
    const off = onPhoneEvent<CarPlayEvent>("carplay", (e) => {
      if (e.kind === "connection") setConnected(e.connected);
    });
    // The car may have connected before the JS was listening (a launch from the car screen).
    void phoneRequest<{ connected: boolean }>("carplay.state")
      .then((s) => live && setConnected(s.connected))
      .catch(() => undefined);
    return () => {
      live = false;
      off();
    };
  }, []);
  return connected;
}

export function useCarPlayHome(sections: CarPlaySection[]) {
  const lastSectionsRef = useRef<CarPlaySection[] | null>(null);
  const lastSerializedRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastSectionsRef.current === sections) return;
    lastSectionsRef.current = sections;
    const serialized = JSON.stringify(sections);
    if (lastSerializedRef.current === serialized) return;
    lastSerializedRef.current = serialized;
    carPlayNative.setHome(sections);
  }, [sections]);
}

/** Taps on the rows and the voice screen's buttons; the car's list knows the JS listens from here on. */
export function useCarPlayEvents(handlers: { onRowSelect?: (id: string) => void; onVoiceControlAction?: (action: CarPlayVoiceAction) => void }) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const off = onPhoneEvent<CarPlayEvent>("carplay", (e) => {
      if (e.kind === "row") ref.current.onRowSelect?.(e.id);
      else if (e.kind === "voice") ref.current.onVoiceControlAction?.(e.action);
    });
    carPlayNative.ready(true);
    return () => {
      carPlayNative.ready(false);
      off();
    };
  }, []);
}
