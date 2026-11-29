/// <reference path="../../../js/natives.d.ts" />
// Live voice's WebRTC peer, which runs in a hidden WebView the app keeps (voice-page.ts,
// ios/StellaRune/VoicePeer.swift). One call at a time: `open` loads the page, `offer` opens the
// microphone and the peer and gives back the offer SDP, `answer` takes the backend's answer, and
// the data channel's events arrive through `on`.

import { onPhoneEvent, phonePost, phoneRequest, PhoneRequestError } from "../../native/app";
import { VOICE_PAGE_HTML } from "./voice-page";

export type VoicePeerEvent =
  | { type: "offer"; sdp: string }
  | { type: "open" }
  | { type: "message"; data: string }
  | { type: "closed" }
  | { type: "state"; state: string }
  | { type: "interrupted" }
  | { type: "error"; message: string; name?: string };

export class VoicePermissionError extends Error {
  constructor() {
    super("Microphone access is needed for realtime voice.");
    this.name = "VoicePermissionError";
  }
}

export class VoicePeer {
  private listener: ((event: VoicePeerEvent) => void) | null = null;
  private off: (() => void) | null = null;
  private offerWaiter: { resolve(sdp: string): void; reject(error: Error): void } | null = null;
  private closed = false;

  constructor() {
    this.off = onPhoneEvent<VoicePeerEvent>("voice", (event) => this.receive(event));
  }

  on(listener: (event: VoicePeerEvent) => void) {
    this.listener = listener;
  }

  async open(): Promise<void> {
    try {
      await phoneRequest("voice.open", { html: VOICE_PAGE_HTML });
    } catch (error) {
      if (error instanceof PhoneRequestError && error.code === "denied") throw new VoicePermissionError();
      throw error;
    }
  }

  offer(): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.offerWaiter = { resolve, reject };
      this.call({ op: "offer" });
    });
  }

  answer(sdp: string) {
    this.call({ op: "answer", sdp });
  }

  send(data: string) {
    this.call({ op: "send", data });
  }

  setMicrophone(enabled: boolean) {
    this.call({ op: "mic", enabled });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.off?.();
    this.off = null;
    this.listener = null;
    this.offerWaiter?.reject(new Error("The realtime voice session ended during setup."));
    this.offerWaiter = null;
    phonePost({ cmd: "voice.close" });
  }

  private call(message: Record<string, unknown>) {
    if (this.closed) return;
    phonePost({ cmd: "voice.call", message: JSON.stringify(message) });
  }

  private receive(event: VoicePeerEvent) {
    if (this.closed) return;
    if (event.type === "offer") {
      this.offerWaiter?.resolve(event.sdp);
      this.offerWaiter = null;
      return;
    }
    if (event.type === "error" && this.offerWaiter) {
      const waiter = this.offerWaiter;
      this.offerWaiter = null;
      waiter.reject(event.name === "NotAllowedError" ? new VoicePermissionError() : new Error(event.message));
      return;
    }
    this.listener?.(event);
  }
}
