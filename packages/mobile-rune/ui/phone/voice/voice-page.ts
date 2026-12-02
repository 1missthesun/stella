// The page live voice's WebRTC peer runs in (ios/StellaRune/VoicePeer.swift keeps it in a hidden
// WKWebView, android/…/VoicePeer.kt in a hidden WebView). It holds only what needs a browser: the microphone, the RTCPeerConnection with its
// "oai-events" data channel, and playback of Stella's voice. The session itself (the backend
// calls, the SDP exchange, the events) runs in the app's JS (phone-voice-session.ts).
//
// In: `window.__voice.handle(json)` with `{op}`: `offer` (open the microphone and peer, reply
// with the offer SDP), `answer {sdp}`, `send {data}`, `mic {enabled}`, `close`.
// Out: `{type}` over `webkit.messageHandlers.voice` (iOS) or `StellaVoiceHost.postMessage` (Android): `ready`, `offer {sdp}`, `open`,
// `message {data}`, `closed`, `state {state}`, `error {message, name}`.

function voicePage() {
  type Out = Record<string, unknown> & { type: string };
  const w = window as unknown as {
    webkit?: { messageHandlers: { voice: { postMessage(m: string): void } } };
    StellaVoiceHost?: { postMessage(m: string): void; micFile(): string };
    __voice: { handle(raw: string): void };
    __stellaMicFile?: string;
  };
  const host = w.webkit?.messageHandlers.voice ?? w.StellaVoiceHost;
  const post = (m: Out) => host?.postMessage(JSON.stringify(m));
  const micFile = w.__stellaMicFile || w.StellaVoiceHost?.micFile() || "";
  let pc: RTCPeerConnection | null = null;
  let channel: RTCDataChannel | null = null;
  let stream: MediaStream | null = null;
  let track: MediaStreamTrack | null = null;
  let player: HTMLAudioElement | null = null;
  let context: AudioContext | null = null;
  let stand: AudioBufferSourceNode | null = null;
  let standStarted = false;

  const fail = (error: unknown) => {
    const e = error as { message?: string; name?: string };
    post({ type: "error", message: e?.message || String(error), name: e?.name || "Error" });
  };

  // Dev builds can play a recording in place of the room (STELLA_MIC_FILE), once the microphone opens.
  const standInStream = async (base64: string): Promise<MediaStream> => {
    context = new AudioContext();
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const buffer = await context.decodeAudioData(bytes.buffer);
    const out = context.createMediaStreamDestination();
    stand = context.createBufferSource();
    stand.buffer = buffer;
    stand.connect(out);
    return out.stream;
  };

  const open = async () => {
    stream = micFile
      ? await standInStream(micFile)
      : await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
    track = stream.getAudioTracks()[0] ?? null;
    if (!track) throw new Error("No microphone track is available.");
    track.enabled = false;
    const peer = new RTCPeerConnection({ iceCandidatePoolSize: 1 });
    pc = peer;
    peer.addTrack(track, stream);
    peer.ontrack = (event) => {
      const remote = event.streams[0];
      if (!remote || player) return;
      player = new Audio();
      player.autoplay = true;
      player.setAttribute("playsinline", "");
      player.srcObject = remote;
      player.play().catch(() => undefined);
    };
    peer.onconnectionstatechange = () => post({ type: "state", state: peer.connectionState });
    // The event channel has to exist before the offer so it is part of the negotiated session.
    const dc = peer.createDataChannel("oai-events");
    channel = dc;
    dc.onopen = () => post({ type: "open" });
    dc.onclose = () => post({ type: "closed" });
    dc.onerror = () => post({ type: "error", message: "The realtime voice connection was interrupted.", name: "ChannelError" });
    dc.onmessage = (event) => post({ type: "message", data: typeof event.data === "string" ? event.data : "" });
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    post({ type: "offer", sdp: peer.localDescription?.sdp ?? offer.sdp ?? "" });
  };

  const close = () => {
    try {
      channel?.close();
    } catch {}
    try {
      pc?.close();
    } catch {}
    for (const t of stream?.getTracks() ?? []) t.stop();
    try {
      stand?.stop();
    } catch {}
    void context?.close().catch(() => undefined);
    if (player) {
      player.pause();
      player.srcObject = null;
    }
    channel = null;
    pc = null;
    stream = null;
    track = null;
    player = null;
    context = null;
    stand = null;
  };

  w.__voice = {
    handle(raw: string) {
      let m: { op?: string; sdp?: string; data?: string; enabled?: boolean };
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      switch (m.op) {
        case "offer":
          open().catch(fail);
          return;
        case "answer":
          pc?.setRemoteDescription({ type: "answer", sdp: m.sdp ?? "" }).catch(fail);
          return;
        case "send":
          if (channel?.readyState === "open" && typeof m.data === "string") channel.send(m.data);
          return;
        case "mic":
          if (track) track.enabled = m.enabled === true;
          if (m.enabled && stand && !standStarted) {
            standStarted = true;
            void context?.resume();
            stand.start();
          }
          return;
        case "close":
          close();
          return;
      }
    },
  };
  post({ type: "ready" });
}

/** The page, whole: one inline script. */
export const VOICE_PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Stella voice</title></head><body><script>(${voicePage.toString()})();</script></body></html>`;
