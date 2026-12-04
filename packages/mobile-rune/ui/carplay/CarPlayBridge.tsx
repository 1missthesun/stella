// Stella on a car's screen (packages/mobile's CarPlayBridge, 1.0.49): tap "Talk to Stella", speak,
// tap again to send; the message goes to the chat the phone has open, and Stella's replies are
// read aloud as they land, one after another. "Hear the last reply" reads the latest again.
//
// Mounted beside the phone's UI (PhoneRoot), not inside a page: a launch from the car screen
// alone has no phone screen, and the loop still runs. It uses the phone's own pieces: dictation's
// session and the app's microphone (Mic.swift), the chat's own send (`stella:send-message`, which
// the open chat's runtime sends), the chat's messages (chat-feed.ts) and the read-aloud stream
// (ui/native/speech.ts). The list itself is native (ios/StellaRune/CarPlay.swift).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { hasAiConsent } from "@/global/ai-consent/ai-consent-gate";
import { DictationSession, type DictationSessionState } from "@/features/dictation/services/dictation-session";
import { cachedDictationRoute, resolveDictationRoute } from "@/features/dictation/services/dictation-transcriber";
import { STELLA_SEND_MESSAGE_EVENT, type StellaSendMessageDetail } from "@/shared/lib/stella-send-message";
import { phoneRequest } from "../native/app";
import { prepareSpeech, speak, stopSpeech, type PreparedSpeech } from "../native/speech";
import { buildHome, REPLAY_ROW_ID, TALK_ROW_ID, type CarPlayHomeState, type CarPlayPhase } from "./carplay-home";
import { useChatFeed } from "./chat-feed";
import { carPlayNative, carPlaySupported, useCarPlayConnected, useCarPlayEvents, useCarPlayHome } from "./native";
import { ReplyQueue, replyOf, type Reply } from "./reply-queue";

/** How long "thinking" waits for the turn to start after a send before it gives up showing it. */
const SEND_START_TIMEOUT_MS = 10_000;
const NOTICE_MS = 4000;

type Dictation = "idle" | "recording" | "transcribing";

const log = (msg: string) => console.info(`[carplay] ${msg}`);

export function CarPlayBridge() {
  if (!carPlaySupported()) return null;
  return <CarPlayBridgeIOS />;
}

function CarPlayBridgeIOS() {
  const connected = useCarPlayConnected();
  const { hasConnectedAccount, isLoading } = useAuthSessionState();
  if (!connected) return null;
  if (!hasConnectedAccount) return <StaticHome state={isLoading ? { kind: "connecting" } : { kind: "signedOut" }} />;
  return <CarPlayVoiceLoop />;
}

function StaticHome({ state }: { state: CarPlayHomeState }) {
  useCarPlayHome(buildHome(state));
  useCarPlayEvents({});
  return null;
}

const joinTranscript = (base: string, next: string) => {
  const a = base.trim();
  const b = next.trim();
  return a && b ? `${a} ${b}` : a || b;
};

function CarPlayVoiceLoop() {
  const feed = useChatFeed();
  const ready = Boolean(feed && feed.conversationId && !feed.loading);
  const conversationId = feed?.conversationId ?? null;
  const streaming = Boolean(feed?.streaming);
  const replies = useMemo(() => (feed?.messages ?? []).map(replyOf).filter((r): r is Reply => r !== null), [feed?.messages]);

  const [phase, setPhase] = useState<CarPlayPhase>("idle");
  const [notice, setNotice] = useState<string | null>(null);
  const [dictation, setDictation] = useState<Dictation>("idle");
  const [live, setLive] = useState(false);

  const repliesRef = useRef(replies);
  repliesRef.current = replies;
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;
  const [queue] = useState(() => new ReplyQueue());
  /** The chat whose replies are known: a different one is known afresh, never read as new. */
  const baselineRef = useRef<string | null>(null);
  /** False once the car is gone: nothing that was on its way starts the mic or reads aloud. */
  const aliveRef = useRef(true);
  const currentRef = useRef<string | null>(null);
  const preparedRef = useRef(new Map<string, PreparedSpeech>());
  const startingRef = useRef(false);
  const awaitingReplyRef = useRef(false);
  const pendingSendRef = useRef<string | null>(null);
  const dictationRef = useRef<Dictation>("idle");
  const sessionRef = useRef<DictationSession | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshPhase = useCallback(() => {
    const status = dictationRef.current;
    if (status === "recording" || startingRef.current) setPhase("listening");
    else if (status === "transcribing" || pendingSendRef.current) setPhase("thinking");
    else if (currentRef.current) setPhase("speaking");
    else if (awaitingReplyRef.current) setPhase("thinking");
    else setPhase("idle");
  }, []);

  const setDictationState = useCallback(
    (next: Dictation) => {
      dictationRef.current = next;
      setDictation(next);
    },
    [],
  );

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);

  const prefetchNext = useCallback(() => {
    const upcoming = queue.peek();
    if (!upcoming || preparedRef.current.has(upcoming.id)) return;
    const prepared = prepareSpeech(upcoming.text);
    if (prepared) preparedRef.current.set(upcoming.id, prepared);
  }, [queue]);

  const clearQueue = useCallback(() => {
    queue.clear();
    for (const prepared of preparedRef.current.values()) prepared.cancel();
    preparedRef.current.clear();
  }, [queue]);

  // Reads the next queued reply once nothing else holds the car's audio.
  const pump = useCallback(() => {
    if (!aliveRef.current) return;
    if (currentRef.current || dictationRef.current !== "idle" || pendingSendRef.current || !queue.accepting) {
      refreshPhase();
      return;
    }
    const next = queue.next();
    if (!next) {
      refreshPhase();
      return;
    }
    currentRef.current = next.id;
    refreshPhase();
    const prepared = preparedRef.current.get(next.id);
    preparedRef.current.delete(next.id);
    log(`reading ${next.id} aloud (${next.text.length} chars)`);
    void speak(next.text, next.id, { prepared }).finally(() => {
      if (currentRef.current !== next.id) return;
      currentRef.current = null;
      pump();
    });
    prefetchNext();
  }, [prefetchNext, queue, refreshPhase]);

  const scan = useCallback(() => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    const retryIn = queue.scan(repliesRef.current, streamingRef.current);
    if (retryIn !== null) settleTimerRef.current = setTimeout(scan, retryIn);
    pump();
    if (currentRef.current) prefetchNext();
  }, [prefetchNext, pump, queue]);

  // What the chat held when the car connected is already known: only new replies are read. Another
  // chat opened on the phone is known afresh: what was queued or reading from the last one stops,
  // and a recording made for it isn't sent into this one.
  useEffect(() => {
    if (!ready || !conversationId) return;
    if (baselineRef.current !== conversationId) {
      const first = baselineRef.current === null;
      baselineRef.current = conversationId;
      if (!first) {
        clearQueue();
        if (currentRef.current) {
          currentRef.current = null;
          stopSpeech();
        }
        const session = sessionRef.current;
        if (session) {
          sessionRef.current = null;
          void session.cancel();
          setDictationState("idle");
          showNotice("The chat changed on the phone. Try again.");
        }
      }
      queue.markAllKnown(repliesRef.current);
      if (first) setLive(true);
      refreshPhase();
      return;
    }
    scan();
  }, [ready, conversationId, replies, streaming, scan, queue, clearQueue, refreshPhase, setDictationState, showNotice]);

  // A reply is on its way while the turn runs; "thinking" ends with it.
  const prevStreamingRef = useRef(streaming);
  useEffect(() => {
    const was = prevStreamingRef.current;
    prevStreamingRef.current = streaming;
    if (streaming && sendStartTimerRef.current) {
      clearTimeout(sendStartTimerRef.current);
      sendStartTimerRef.current = null;
    }
    if (was && !streaming && awaitingReplyRef.current) {
      awaitingReplyRef.current = false;
      refreshPhase();
    }
  }, [streaming, refreshPhase]);

  const sendText = useCallback(
    (text: string) => {
      pendingSendRef.current = null;
      queue.markAllKnown(repliesRef.current);
      clearQueue();
      queue.accepting = true;
      awaitingReplyRef.current = true;
      log(`sending ${text.length} chars`);
      const detail: StellaSendMessageDetail = {
        text,
        onResult: (accepted) => {
          log(`send ${accepted ? "accepted" : "refused"}`);
          if (accepted) return;
          awaitingReplyRef.current = false;
          showNotice("Couldn't send that. Try again.");
          refreshPhase();
        },
      };
      window.dispatchEvent(new CustomEvent(STELLA_SEND_MESSAGE_EVENT, { detail }));
      if (sendStartTimerRef.current) clearTimeout(sendStartTimerRef.current);
      sendStartTimerRef.current = setTimeout(() => {
        sendStartTimerRef.current = null;
        if (!awaitingReplyRef.current || streamingRef.current) return;
        awaitingReplyRef.current = false;
        refreshPhase();
      }, SEND_START_TIMEOUT_MS);
      refreshPhase();
    },
    [clearQueue, queue, refreshPhase, showNotice],
  );

  // Dictation's own session, as the composer's (use-dictation) runs it: the app's microphone, the
  // account's transcription. The transcript, once in, is the message.
  const startDictation = useCallback(async (): Promise<boolean> => {
    const cached = cachedDictationRoute();
    const route = cached && cached !== "needs-key" ? Promise.resolve(cached) : resolveDictationRoute();
    const session = new DictationSession();
    sessionRef.current = session;
    let transcript = "";
    const onState = (state: DictationSessionState) => {
      if (sessionRef.current !== session) return;
      if (state === "starting" || state === "listening") setDictationState("recording");
      else if (state === "transcribing") setDictationState("transcribing");
      else {
        sessionRef.current = null;
        const text = transcript.trim();
        if (state === "idle" && text) pendingSendRef.current = text;
        setDictationState("idle");
        if (state === "error") showNotice("Couldn't hear that. Try again.");
        else if (pendingSendRef.current) sendText(pendingSendRef.current);
      }
    };
    try {
      await session.start(
        {
          onNeedsKey: () => showNotice("Voice input isn't set up for this account"),
          onFinalTranscript: (text) => {
            transcript = joinTranscript(transcript, text);
          },
          onStateChange: onState,
        },
        { route, captureId: crypto.randomUUID() },
      );
    } catch (error) {
      log(`dictation didn't start: ${(error as Error)?.message}`);
      if (sessionRef.current === session) sessionRef.current = null;
      setDictationState("idle");
      return false;
    }
    return sessionRef.current === session;
  }, [sendText, setDictationState, showNotice]);

  // Back to idle with nothing to send: replies that came in meanwhile can be read now.
  useEffect(() => {
    if (dictation !== "recording") carPlayNative.setVoiceControl(null);
    if (dictation === "idle" && !startingRef.current && !pendingSendRef.current && !queue.accepting) {
      queue.accepting = true;
      pump();
    }
    refreshPhase();
  }, [dictation, pump, refreshPhase, queue]);

  const sendRecording = useCallback(() => {
    if (dictationRef.current !== "recording") return;
    carPlayNative.setVoiceControl(null);
    void sessionRef.current?.stop();
  }, []);

  const cancelRecording = useCallback(() => {
    carPlayNative.setVoiceControl(null);
    if (dictationRef.current === "recording") void sessionRef.current?.cancel();
  }, []);

  const startListening = useCallback(async () => {
    if (!hasAiConsent()) {
      showNotice("Allow voice input in Stella when you're parked");
      return;
    }
    const permission = await phoneRequest<{ status: string }>("mic.permission").catch(() => null);
    if (!aliveRef.current) return;
    if (permission?.status !== "granted") {
      showNotice("Allow microphone access for Stella when you're parked");
      return;
    }
    queue.accepting = false;
    clearQueue();
    currentRef.current = null;
    startingRef.current = true;
    stopSpeech();
    setNotice(null);
    setPhase("listening");
    carPlayNative.setVoiceControl("listening");
    log("listening");
    const started = await startDictation();
    startingRef.current = false;
    if (!aliveRef.current) return;
    if (started) {
      setPhase("listening");
      return;
    }
    carPlayNative.setVoiceControl(null);
    queue.accepting = true;
    showNotice("Couldn't start listening. Try again.");
    refreshPhase();
  }, [clearQueue, queue, refreshPhase, showNotice, startDictation]);

  const onTalk = useCallback(() => {
    const status = dictationRef.current;
    if (status === "recording") {
      sendRecording();
      return;
    }
    if (status === "transcribing" || pendingSendRef.current || startingRef.current) return;
    void startListening();
  }, [sendRecording, startListening]);

  const onReplay = useCallback(() => {
    if (dictationRef.current !== "idle" || pendingSendRef.current || startingRef.current) return;
    const latest = repliesRef.current.at(-1);
    if (!latest) return;
    if (!hasAiConsent()) {
      showNotice("Allow voice in Stella when you're parked");
      return;
    }
    clearQueue();
    stopSpeech();
    currentRef.current = null;
    queue.accepting = true;
    queue.push(latest.id, latest.text);
    pump();
  }, [clearQueue, pump, queue, showNotice]);

  useCarPlayEvents({
    onRowSelect: (id) => {
      log(`row ${id}`);
      if (id === TALK_ROW_ID) onTalk();
      else if (id === REPLAY_ROW_ID) onReplay();
    },
    onVoiceControlAction: (action) => {
      if (action === "send") sendRecording();
      else cancelRecording();
    },
  });

  const hasReply = replies.length > 0;
  const homeSections = useMemo(
    () => buildHome(live ? { kind: "ready", phase, hasReply, notice } : { kind: "connecting" }),
    [live, phase, hasReply, notice],
  );
  useCarPlayHome(homeSections);

  // A reply on its way with the phone locked and nothing playing: the app stays up for it.
  const holdBackground = phase === "thinking";
  useEffect(() => {
    carPlayNative.setBackgroundActivity(holdBackground);
  }, [holdBackground]);

  useEffect(
    () => () => {
      // Gone first, so a reading that settles, a permission or a transcript that answers late
      // starts nothing: a multi-part reply's next part would play through the phone's speaker.
      aliveRef.current = false;
      queue.accepting = false;
      queue.clear();
      const speaking = currentRef.current;
      currentRef.current = null;
      if (speaking) stopSpeech();
      const session = sessionRef.current;
      sessionRef.current = null;
      void session?.cancel();
      for (const prepared of preparedRef.current.values()) prepared.cancel();
      preparedRef.current.clear();
      carPlayNative.setVoiceControl(null);
      carPlayNative.setBackgroundActivity(false);
      for (const timer of [settleTimerRef, sendStartTimerRef, noticeTimerRef]) if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return null;
}
