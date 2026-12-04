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
// in its App Group until a composer has taken it (ios/StellaRune/ShareInbox.swift): `share.take`
// answers one without deleting it, and `share.ack` deletes it only once it's in the composer, so
// a share made while signed out, or one taken as the chat went away, waits for the next composer.
// It's asked for when the composer mounts, when the app comes to the front, and when the
// extension opens the app (`phone.share`).

type Taken = { id: string; text?: string; paths?: string[]; failed?: number };
/** Puts a share in its composer; false when it couldn't (that composer is gone). */
type Sink = { take: (share: Taken) => Promise<boolean> };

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
      // The newest composer on screen. Until it has the share, the share stays in the App Group.
      const sink = sinks[sinks.length - 1];
      if (!sink) return;
      const placed = await sink.take(share).catch((error: unknown) => {
        console.warn("[share] couldn't put the share in the composer", error);
        return false;
      });
      if (!placed) return;
      const acknowledged = await phoneRequest<boolean>("share.ack", { shareId: share.id }).catch(() => false);
      // Taking it again would put it in the composer twice: stop until the next nudge.
      if (!acknowledged) return;
      // Another may be waiting behind it.
      again = true;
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
      take: async (share) => {
        if (!sinks.includes(sink)) return false;
        const { composer: c, conversationId: chat } = latest.current;
        const text = share.text?.trim() ?? "";
        const paths = share.paths ?? [];
        if (share.failed) console.warn(`[share] ${share.failed} shared file(s) couldn't be read`);
        if (!text && paths.length === 0) return true;
        phoneNav.selectTab("chat");
        if (text) c.setMessage((previous) => (previous.trim() ? `${previous.trimEnd()} ${text}` : text));
        if (paths.length > 0) {
          await attachPathsToContext(paths, c.setChatContext, { conversationId: chat, owner: currentBrowserAttachmentOwner() });
        }
        c.requestFocus?.();
        return true;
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
