/// <reference path="../../js/natives.d.ts" />
// The Home Screen widget (ios/Extensions/StellaWidget), as in the React Native app 1.0.49: "Ask
// Stella" over the computer the phone uses, Connected or Asleep, or "Tap to chat" without one.
// The app hands the native side a snapshot whenever it changes (`homeWidget.update`,
// ios/StellaRune/HomeWidget.swift), which stores it in the App Group and reloads the widget. A tap
// on the widget opens `stella-rune://chat`, which brings the chat to the front.

import { useEffect, useMemo } from "react";
import { onEngineEvent } from "../../../desktop-rune/host/bridge";
import { useAccountComputers, usePairedComputers, usePhoneDestination } from "./chat-settings/destination";
import { phoneNav } from "./nav";

type Snapshot = { paired: boolean; online: boolean; platform?: string };

const UNPAIRED: Snapshot = { paired: false, online: false };
let last: string | null = null;

function post(snapshot: Snapshot) {
  const text = JSON.stringify(snapshot);
  if (text === last) return;
  last = text;
  __native.post(JSON.stringify({ cmd: "homeWidget.update", ...snapshot }));
}

/**
 * The computer the phone's Stella works on, and whether it's reachable: the paired computer over
 * the device link (its link state), or the account computer chosen as where chats run (its
 * presence). Cloud, Automatic and no destination at all are "Tap to chat".
 */
export function useHomeWidgetSync(): void {
  const destination = usePhoneDestination();
  const pairedComputers = usePairedComputers();
  const deviceId = destination.kind === "account" && destination.target.mode === "device" ? destination.target.deviceId : null;
  const accountComputers = useAccountComputers(deviceId !== null);
  const snapshot = useMemo((): Snapshot | null => {
    if (destination.kind === "paired") {
      const computer = pairedComputers.find((c) => c.id === destination.computerId);
      // Until the link has read its computers, keep what the widget shows.
      if (!computer) return null;
      return { paired: true, online: computer.link.state === "online" && !computer.update, platform: computer.name };
    }
    if (deviceId) {
      if (!accountComputers) return null;
      const computer = accountComputers.find((c) => c.deviceId === deviceId);
      if (!computer) return UNPAIRED;
      return { paired: true, online: computer.status === "online", ...(computer.label ? { platform: computer.label } : {}) };
    }
    return UNPAIRED;
  }, [destination, pairedComputers, deviceId, accountComputers]);
  useEffect(() => {
    if (snapshot) post(snapshot);
  }, [snapshot]);
}

/** A tap on the widget: the chat, with any drawer shut. */
export function listenForWidgetLinks() {
  onEngineEvent("open-url", ({ url }) => {
    if (typeof url === "string" && /^stella-rune:\/\/chat\/?$/i.test(url.trim())) phoneNav.selectTab("chat");
  });
}
