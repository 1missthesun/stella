// The live voice call, full screen over the chat, as packages/mobile's RealtimeVoiceOverlay:
// "Realtime voice" and the call's state at the top, Stella's character listening and speaking in
// the middle, what is being said (or the problem and one way out) under it, and End at the bottom.
// It runs one PhoneVoiceSession for the chat the composer opened it from, hands requests to that
// chat as the person's messages, and ends when the app leaves the screen.

import { useEffect, useRef, useState } from "react";
import type { TaskItem } from "@/features/chat/lib/event-transforms";
import { useChatMessages } from "@/context/use-chat-messages";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { openExternalUrl } from "@/platform/electron/open-external";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";
import { SIGN_IN_TOAST_ACTION } from "@/shared/lib/auth-cta";
import { STELLA_SEND_MESSAGE_EVENT, type StellaSendMessageDetail } from "@/shared/lib/stella-send-message";
import type { MessageRecord } from "@stella/contracts/local-chat";
import { Icon } from "../../../../desktop-rune/ui/kit";
import { StellaCharacter } from "../../../../desktop-rune/ui/kit/StellaCharacter";
import { alpha } from "../../../../desktop-rune/ui/theme";
import { computerMode } from "../../computer/computer-mode";
import { useAppVisible } from "../../saved-values/visible";
import { tapLight } from "../account/kit";
import { glyph } from "../icons";
import { usePhoneInsets } from "../insets";
import { rt, useRn } from "../rn";
import { useWindowSize } from "../stage";
import { INITIAL_VOICE_SNAPSHOT, PhoneVoiceSession, type VoiceSnapshot } from "./phone-voice-session";
import type { VoiceChatRequest } from "./voice-protocol";
import { phoneVoice, usePhoneVoiceCall, type PhoneVoiceCall } from "./voice-store";

// Above every sheet and drawer of the phone shell; under the connect screens (200).
const RAISE = 90;

const LOOK = {
  eyebrow: rt(11, 600, 1.6),
  status: rt(17, 500, -0.25),
  transcript: rt(17, 400, -0.25, 25),
  hint: rt(14, 400, 0, 21),
  error: rt(15, 400, 0, 22),
  action: rt(14, 600),
  end: rt(12, 500),
} as const;

const statusFor = (s: VoiceSnapshot): string => {
  switch (s.phase) {
    case "connecting":
      return "Connecting";
    case "assistant-speaking":
      return "Stella is speaking";
    case "user-speaking":
    case "listening":
      return "Listening";
    case "error":
      return "Voice disconnected";
  }
};

const moodFor = (s: VoiceSnapshot) => {
  if (s.phase === "error") return "confused" as const;
  if (!s.isConnected) return "waking" as const;
  if (s.isAssistantSpeaking) return "speaking" as const;
  if (s.isUserSpeaking) return "listening" as const;
  return "idle" as const;
};

/** Hands the call's request to the chat as the person's message, as the composer would send it. */
const sendToChat = (text: string): Promise<VoiceChatRequest | null> =>
  new Promise((resolve) => {
    const sentAt = Date.now();
    const detail: StellaSendMessageDetail = { text, onResult: (accepted) => resolve(accepted ? { text, sentAt } : null) };
    window.dispatchEvent(new CustomEvent(STELLA_SEND_MESSAGE_EVENT, { detail }));
  });

export function PhoneVoiceScreen() {
  const call = usePhoneVoiceCall();
  return call ? <VoiceCall key={call.key} call={call} /> : null;
}

function VoiceCall({ call }: { call: PhoneVoiceCall }) {
  const c = useRn();
  const insets = usePhoneInsets();
  const size = useWindowSize();
  const visible = useAppVisible();
  const { hasConnectedAccount } = useAuthSessionState();
  const runtime = useChatRuntime();
  const messages = useChatMessages();
  const tasks: readonly TaskItem[] = runtime.conversation.tasks;
  const busy = runtime.conversation.streaming.isStreaming;
  const signInRequired = !hasConnectedAccount && !computerMode.current();
  const [snapshot, setSnapshot] = useState<VoiceSnapshot>(INITIAL_VOICE_SNAPSHOT);
  const [retry, setRetry] = useState(0);
  const session = useRef<PhoneVoiceSession | null>(null);
  const messagesRef = useRef<readonly MessageRecord[]>(messages);
  messagesRef.current = messages;

  useEffect(() => {
    setSnapshot({ ...INITIAL_VOICE_SNAPSHOT });
    if (signInRequired) {
      setSnapshot({ ...INITIAL_VOICE_SNAPSHOT, phase: "error", error: "Sign in to Stella to use realtime voice." });
      return;
    }
    const s = new PhoneVoiceSession({
      execution: computerMode.current() ? "computer" : "phone",
      messages: () => messagesRef.current,
      onSnapshot: setSnapshot,
      onPerformAction: sendToChat,
      onEndRequested: () => phoneVoice.close(),
    });
    session.current = s;
    void s.start();
    return () => {
      if (session.current === s) session.current = null;
      void s.stop("ended");
    };
  }, [call.conversationId, retry, signInRequired]);

  useEffect(() => {
    session.current?.sync(messages, tasks, busy);
  }, [messages, tasks, busy, snapshot.isConnected]);

  // packages/mobile closes the call when the app goes to the background.
  useEffect(() => {
    if (!visible) phoneVoice.close();
  }, [visible]);

  const end = () => {
    tapLight();
    phoneVoice.close();
  };

  const error = snapshot.error;
  const lower = error?.toLowerCase() ?? "";
  const action = lower.includes("sign in")
    ? {
        label: "Sign in",
        onPress: () => {
          phoneVoice.close();
          SIGN_IN_TOAST_ACTION.onClick();
        },
      }
    : lower.includes("microphone access")
      ? { label: "Open Settings", onPress: () => openExternalUrl("app-settings:") }
      : { label: "Try again", onPress: () => setRetry((n) => n + 1) };

  const creature = Math.min(size.w - 40, size.h * 0.46, 360);

  return (
    <col
      id="phone-voice"
      role="dialog"
      label="Realtime voice"
      fixed
      inset={0}
      raise={RAISE}
      fill={c.background}
      pt={insets.top + 14}
      pb={insets.bottom + 14}
      px={20}
      align="center"
      justify="between"
      enter={{ opacity: 0, dur: 0.25 }}
      exit={{ opacity: 0, dur: 0.2 }}
      modal={{}}
      onDismiss={end}
    >
      <col align="center" gap={8} minH={72} pt={8}>
        <text {...LOOK.eyebrow} color={c.textMuted} textCase="upper">
          Realtime voice
        </text>
        <text id="phone-voice-status" {...LOOK.status} color={c.text}>
          {statusFor(snapshot)}
        </text>
      </col>

      <box w={creature} h={creature} center inert>
        <StellaCharacter size={Math.round(creature * 0.62)} state={moodFor(snapshot)} shape="star" eyeColor={c.background} paused={!visible} />
      </box>

      <col w="full" minH={104} px={20} align="center" justify="center">
        {error ? (
          <>
            <text id="phone-voice-error" {...LOOK.error} color={c.text} textAlign="center" maxW={380}>
              {error}
            </text>
            <row id="phone-voice-action" role="button" label={action.label} focusable mt={16} px={20} py={10} radius={18} fill={c.accent} pressScale={0.97} onPress={action.onPress}>
              <text {...LOOK.action} color={c.accentForeground}>
                {action.label}
              </text>
            </row>
          </>
        ) : snapshot.transcript ? (
          <text id="phone-voice-transcript" {...LOOK.transcript} color={c.text} textAlign="center" maxW={420} maxLines={3}>
            {snapshot.transcript}
          </text>
        ) : (
          <text id="phone-voice-hint" {...LOOK.hint} color={c.textMuted} textAlign="center">
            {snapshot.isConnected ? "Speak naturally. You can interrupt at any time." : "Starting a secure voice session…"}
          </text>
        )}
      </col>

      <col align="center" gap={7} minH={82} pb={4}>
        <box
          id="phone-voice-end"
          role="button"
          label="End realtime voice"
          focusable
          w={54}
          h={54}
          radius={27}
          center
          fill={alpha(c.text, 0.08)}
          pressFill={alpha(c.text, 0.14)}
          border={alpha(c.borderStrong, 0.7)}
          borderWidth={0.5}
          pressScale={0.96}
          onPress={end}
        >
          <Icon icon={glyph("xmark")} size={24} color={c.text} />
        </box>
        <text {...LOOK.end} color={c.textMuted}>
          End
        </text>
      </col>
    </col>
  );
}
