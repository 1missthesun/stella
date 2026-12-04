/// <reference path="../../js/natives.d.ts" />
import { useEffect, useRef } from "react";
import { useChatComposer } from "@/context/use-chat-runtime";
import { currentBrowserAttachmentOwner } from "@/features/cloud/browser-chat-attachments";
import { attachPathsToContext } from "../../../desktop-rune/ui/chat/attach-paths";
import { isPhoneApp, onPhoneEvent, phoneRequest } from "../native/app";
import { phoneNav } from "./nav";

// What was shared to Stella from another app's share sheet (ios/Extensions/StellaShareExtension),
// put in the composer as a draft, as the React Native app 1.0.49 did: the text after what's
// already typed, the images as attachments, and the Chat tab brought up. The app keeps a share
// in its App Group until a composer is here to take it (ios/StellaRune/ShareInbox.swift), so a
// share made while signed out waits for the chat. It's asked for when the composer mounts, when
// the app comes to the front, and when the extension opens the app (`phone.share`).

type Taken = { text?: string; paths?: string[]; failed?: number };
type Sink = { take: (share: Taken) => void };

const sinks: Sink[] = [];
let busy = false;
let again = false;
let listening = false;

async function drain() {
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  try {
    do {
      again = false;
      if (sinks.length === 0) return;
      const share = await phoneRequest<Taken | null>("share.take").catch(() => null);
      if (!share) continue;
      // The newest composer on screen; the share was moved out of the App Group, so it lands somewhere.
      const sink = sinks[sinks.length - 1];
      if (sink) sink.take(share);
    } while (again);
  } finally {
    busy = false;
  }
}

function listen() {
  if (listening) return;
  listening = true;
  onPhoneEvent("share", () => void drain());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") void drain();
  });
}

/** Mounted with the chat's composer (above it, in ComputerLinkNotice): puts shares in it. */
export function ShareInboxSink({ conversationId }: { conversationId: string | null }) {
  const composer = useChatComposer();
  const latest = useRef({ composer, conversationId });
  latest.current = { composer, conversationId };

  useEffect(() => {
    if (!isPhoneApp()) return;
    const sink: Sink = {
      take: (share) => {
        const { composer: c, conversationId: chat } = latest.current;
        const text = share.text?.trim() ?? "";
        const paths = share.paths ?? [];
        if (!text && paths.length === 0) return;
        phoneNav.selectTab("chat");
        if (text) c.setMessage((previous) => (previous.trim() ? `${previous.trimEnd()} ${text}` : text));
        if (paths.length > 0) {
          void attachPathsToContext(paths, c.setChatContext, { conversationId: chat, owner: currentBrowserAttachmentOwner() });
        }
        if (share.failed) console.warn(`[share] ${share.failed} shared file(s) couldn't be read`);
        c.requestFocus?.();
      },
    };
    sinks.push(sink);
    listen();
    void drain();
    return () => {
      const at = sinks.indexOf(sink);
      if (at >= 0) sinks.splice(at, 1);
    };
  }, []);

  return null;
}
