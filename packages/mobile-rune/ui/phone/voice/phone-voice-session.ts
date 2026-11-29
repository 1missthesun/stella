// One live voice call from the phone, as packages/mobile's MobileRealtimeVoiceSession: a Stella
// voice session (backend `voice.session`, kept alive with `voice.lease` heartbeats) over WebRTC
// (voice-peer.ts), which hands anything that needs work to the chat it was opened from and
// speaks the chat's answer when it lands.

import { serverNow } from "@stella/contracts/server-clock";
import { VOICE_LEASE_HEADER, VOICE_LIVE_SDP_PATH, type VoiceLeaseEvent } from "@stella/contracts/backend/voice";
import type { MessageRecord } from "@stella/contracts/local-chat";
import { backendClient } from "@/platform/backend/backend-client";
import { voiceBackendFetch } from "@/features/voice/services/voice-backend";
import type { TaskItem } from "@/features/chat/lib/event-transforms";
import { VoicePeer, type VoicePeerEvent } from "./voice-peer";
import {
  buildVoiceAppendEvent,
  buildVoiceCloseEvent,
  buildVoiceHistory,
  buildVoiceMicrophoneEvent,
  buildVoiceSessionInstructions,
  findVoiceRequestCompletion,
  parseVoiceAppendAck,
  parseVoiceDelegationCreated,
  parseVoiceTranscriptDelta,
  realtimeErrorMessage,
  splitVoiceAppendContent,
  VoiceTranscriptAccumulator,
  type VoiceAppendKind,
  type VoiceChatRequest,
  type VoiceExecution,
  type VoicePhase,
} from "./voice-protocol";

const DATA_CHANNEL_OPEN_TIMEOUT_MS = 15_000;
const LEASE_HEARTBEAT_MS = 2_000;
const LEASE_REQUEST_TIMEOUT_MS = 1_500;
const LEASE_MAX_LOCAL_LIFETIME_MS = 10_000;
const LEASE_EXPIRY_SKEW_MS = 1_000;
const SESSION_REQUEST_TIMEOUT_MS = 20_000;
const SESSION_START_TIMEOUT_MS = 10_000;
const SESSION_CLOSE_DRAIN_MS = 1_500;
const SDP_NEGOTIATION_TIMEOUT_MS = 8_000;
const DISCONNECTED_GRACE_MS = 10_000;
const USER_SPEECH_IDLE_MS = 900;
const ASSISTANT_SPEECH_IDLE_MS = 1_200;
const MAX_DELEGATION_RESULT_CHARS = 6_000;

export type VoiceSnapshot = {
  phase: VoicePhase;
  isConnected: boolean;
  isUserSpeaking: boolean;
  isAssistantSpeaking: boolean;
  transcript: string;
  error: string | null;
};

export const INITIAL_VOICE_SNAPSHOT: VoiceSnapshot = {
  phase: "connecting",
  isConnected: false,
  isUserSpeaking: false,
  isAssistantSpeaking: false,
  transcript: "",
  error: null,
};

const DOWN: Partial<VoiceSnapshot> = { phase: "error", isConnected: false, isUserSpeaking: false, isAssistantSpeaking: false };

type SessionOptions = {
  execution: VoiceExecution;
  messages: () => readonly MessageRecord[];
  onSnapshot: (snapshot: VoiceSnapshot) => void;
  /** Sends `text` to the chat as the person's message; null when the chat wouldn't take it. */
  onPerformAction: (text: string) => Promise<VoiceChatRequest | null>;
  onEndRequested: () => void;
};

type Delegated = { delegationId: string; transcript: string; request: VoiceChatRequest; superseded: boolean };

const clearlyEndsConversation = (text: string): boolean => /^(?:okay[, ]*)?(?:bye|goodbye|good night|goodnight|see you|talk (?:to you )?later)[.! ]*$/i.test(text.trim());

const randomId = () => globalThis.crypto?.randomUUID?.() ?? `phone-voice-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export class PhoneVoiceSession {
  private readonly options: SessionOptions;
  private readonly requestId = randomId();
  private peer: VoicePeer | null = null;
  private channelOpen = false;
  private token: { leaseId: string; leaseExpiresAt: number } | null = null;
  private snapshot: VoiceSnapshot = { ...INITIAL_VOICE_SNAPSHOT };
  private started = false;
  private stopped = false;
  private stopEvent: "ended" | "lost" | "expired" = "ended";
  private leaseTerminalReported = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private leaseExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  private userSpeechTimer: ReturnType<typeof setTimeout> | null = null;
  private assistantSpeechTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectedTimer: ReturnType<typeof setTimeout> | null = null;
  private sdpAbort: AbortController | null = null;
  private channelWaiter: { finish: (error?: Error) => void } | null = null;
  private sessionStartWaiter: { finish: (error?: Error) => void } | null = null;
  private sessionCloseWaiter: (() => void) | null = null;
  private sessionLive = false;
  private connectionState = "new";
  private handledDelegations = new Set<string>();
  private delegated: Delegated[] = [];
  private pendingAppends = new Map<string, VoiceAppendKind>();
  private appendSequence = 0;
  private closeAfterNextSpokenReply = false;
  private userTranscript = new VoiceTranscriptAccumulator();
  private assistantTranscript = new VoiceTranscriptAccumulator();

  constructor(options: SessionOptions) {
    this.options = options;
  }

  /** Speaks what the chat answered to the call's requests, once the chat has settled. */
  sync(messages: readonly MessageRecord[], tasks: readonly TaskItem[], chatBusy: boolean): void {
    if (chatBusy || !this.snapshot.isConnected || this.stopped) return;
    for (const entry of [...this.delegated]) {
      const completion = findVoiceRequestCompletion(messages, entry.request, tasks);
      if (!completion) continue;
      this.delegated = this.delegated.filter((d) => d !== entry);
      const result = completion.text.slice(0, MAX_DELEGATION_RESULT_CHARS);
      if (entry.superseded) {
        this.sendAppend(
          "thinking",
          entry.delegationId,
          [`The user replaced this earlier request: "${entry.transcript}". Do not announce its result unless they ask.`, completion.failed ? `It failed: ${result}` : `It returned: ${result}`].join("\n"),
        );
        continue;
      }
      this.sendAppend("commentary", entry.delegationId, completion.failed ? `That did not work out: ${result}` : result);
    }
  }

  async start(): Promise<void> {
    if (this.started || this.stopped) return;
    this.started = true;
    this.publish({ ...INITIAL_VOICE_SNAPSHOT });
    try {
      const peer = new VoicePeer();
      this.peer = peer;
      peer.on((event) => this.onPeerEvent(event));
      await peer.open();
      if (this.stopped) return;

      const session = await backendClient.call(
        "voice.session",
        {
          instructions: buildVoiceSessionInstructions(this.options.execution),
          ...(() => {
            const history = buildVoiceHistory(this.options.messages());
            return history.length ? { history } : {};
          })(),
        },
        { timeoutMs: SESSION_REQUEST_TIMEOUT_MS },
      );
      this.token = { leaseId: session.leaseId, leaseExpiresAt: session.leaseExpiresAt };
      if (this.stopped) {
        await this.reportLeaseTerminal(this.stopEvent);
        return;
      }
      this.startLeaseReporting();

      const offer = await peer.offer();
      if (this.stopped) return;
      const sdpAbort = new AbortController();
      this.sdpAbort = sdpAbort;
      let timedOut = false;
      const sdpTimer = setTimeout(() => {
        timedOut = true;
        sdpAbort.abort();
      }, SDP_NEGOTIATION_TIMEOUT_MS);
      let answer: string;
      try {
        const response = await voiceBackendFetch(VOICE_LIVE_SDP_PATH, {
          body: offer,
          contentType: "application/sdp",
          headers: { [VOICE_LEASE_HEADER]: session.leaseId },
          signal: sdpAbort.signal,
        });
        answer = await response.text();
      } catch (error) {
        if (timedOut) throw new Error("Realtime voice negotiation took too long.");
        throw error;
      } finally {
        clearTimeout(sdpTimer);
        if (this.sdpAbort === sdpAbort) this.sdpAbort = null;
      }
      if (this.stopped) return;
      peer.answer(answer);
      await this.waitFor("channel", DATA_CHANNEL_OPEN_TIMEOUT_MS, "Realtime voice took too long to connect.");
      if (this.stopped) return;
      await this.waitFor("session", SESSION_START_TIMEOUT_MS, "The voice session took too long to start.");
      if (this.stopped) return;
      this.sessionLive = true;
      this.setMicrophoneMuted(false);
      peer.setMicrophone(true);
      this.publish({ phase: "listening", isConnected: true, error: null });
    } catch (error) {
      if (this.stopped) return;
      const message = error instanceof Error ? error.message : "Could not start realtime voice.";
      this.stopped = true;
      this.stopEvent = "lost";
      this.publish({ ...DOWN, error: message });
      await Promise.allSettled([this.releaseConnection(), this.reportLeaseTerminal("lost")]);
    }
  }

  async stop(event: "ended" | "lost" | "expired" = "ended"): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.stopEvent = event;
    await Promise.allSettled([this.releaseConnection(), this.reportLeaseTerminal(event)]);
  }

  private publish(patch: Partial<VoiceSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.options.onSnapshot(this.snapshot);
  }

  private waitFor(what: "channel" | "session", timeoutMs: number, timeoutMessage: string): Promise<void> {
    if (what === "channel" && this.channelOpen) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (what === "channel" && this.channelWaiter?.finish === finish) this.channelWaiter = null;
        if (what === "session" && this.sessionStartWaiter?.finish === finish) this.sessionStartWaiter = null;
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error(timeoutMessage)), timeoutMs);
      if (what === "channel") this.channelWaiter = { finish };
      else this.sessionStartWaiter = { finish };
    });
  }

  private onPeerEvent(event: VoicePeerEvent) {
    // While a stopped call closes, only the session's own goodbye still matters.
    if (this.stopped && event.type !== "message") return;
    switch (event.type) {
      case "open":
        this.channelOpen = true;
        this.channelWaiter?.finish();
        return;
      case "message": {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        this.handleServerEvent(parsed);
        return;
      }
      case "closed":
        this.channelOpen = false;
        if (this.channelWaiter) this.channelWaiter.finish(new Error("The realtime voice connection closed during setup."));
        else if (this.snapshot.isConnected) void this.failConnection("The realtime voice connection closed.");
        return;
      case "interrupted":
        void this.failConnection("The call was interrupted. Start a new one to keep talking.");
        return;
      case "error":
        void this.failConnection(event.message || "The realtime voice connection was interrupted.");
        return;
      case "state":
        this.onConnectionState(event.state);
        return;
    }
  }

  private onConnectionState(state: string) {
    this.connectionState = state;
    if (state === "failed") {
      this.clearDisconnectedTimer();
      void this.failConnection("The realtime voice connection was interrupted.");
      return;
    }
    if (state === "disconnected") {
      if (this.disconnectedTimer) return;
      this.disconnectedTimer = setTimeout(() => {
        this.disconnectedTimer = null;
        if (this.stopped || this.connectionState !== "disconnected") return;
        void this.failConnection("The realtime voice connection was interrupted.");
      }, DISCONNECTED_GRACE_MS);
      return;
    }
    this.clearDisconnectedTimer();
  }

  private handleServerEvent(event: Record<string, unknown>) {
    const type = typeof event.type === "string" ? event.type : "";
    if (this.stopped) {
      if (type === "session.closed") this.sessionCloseWaiter?.();
      return;
    }
    switch (type) {
      case "session.started":
        this.sessionStartWaiter?.finish();
        return;
      case "session.closed":
        this.sessionLive = false;
        if (this.sessionCloseWaiter) {
          this.sessionCloseWaiter();
          return;
        }
        void this.failConnection("This voice session ended. Start a new one to keep talking.");
        return;
      case "session.input_transcript.delta":
      case "session.output_transcript.delta":
        this.handleTranscriptDelta(event);
        return;
      case "session.delegation.created":
        void this.handleDelegation(event);
        return;
      case "error":
        if (this.sessionStartWaiter) {
          this.sessionStartWaiter.finish(new Error(realtimeErrorMessage(event)));
          return;
        }
        this.resolveAppendAck(event);
        return;
      default:
        this.resolveAppendAck(event);
    }
  }

  private handleTranscriptDelta(event: Record<string, unknown>) {
    const fragment = parseVoiceTranscriptDelta(event);
    if (!fragment) return;
    if (fragment.role === "user") {
      const transcript = this.userTranscript.append(fragment);
      this.publish({ transcript, phase: this.snapshot.isAssistantSpeaking ? "assistant-speaking" : "user-speaking", isUserSpeaking: true });
      if (this.userSpeechTimer) clearTimeout(this.userSpeechTimer);
      this.userSpeechTimer = setTimeout(() => {
        this.userSpeechTimer = null;
        if (this.stopped) return;
        this.publish({ phase: this.snapshot.isAssistantSpeaking ? "assistant-speaking" : "listening", isUserSpeaking: false });
      }, USER_SPEECH_IDLE_MS);
      return;
    }
    const transcript = this.assistantTranscript.append(fragment);
    this.publish({ transcript, phase: "assistant-speaking", isAssistantSpeaking: true });
    if (this.assistantSpeechTimer) clearTimeout(this.assistantSpeechTimer);
    this.assistantSpeechTimer = setTimeout(() => {
      this.assistantSpeechTimer = null;
      if (this.stopped) return;
      this.assistantTranscript.take();
      this.publish({ phase: this.snapshot.isUserSpeaking ? "user-speaking" : "listening", isAssistantSpeaking: false });
      if (this.closeAfterNextSpokenReply) {
        this.closeAfterNextSpokenReply = false;
        this.options.onEndRequested();
      }
    }, ASSISTANT_SPEECH_IDLE_MS);
  }

  private async handleDelegation(event: Record<string, unknown>) {
    const delegation = parseVoiceDelegationCreated(event);
    if (!delegation || this.handledDelegations.has(delegation.id)) return;
    this.handledDelegations.add(delegation.id);
    const transcript = this.userTranscript.take();
    if (!transcript) {
      this.sendAppend("thinking", delegation.id, "Nothing was transcribed for that request. Ask the user to say it again.");
      return;
    }
    const pendingCount = this.delegated.length;
    const text = [
      transcript,
      "",
      [
        this.options.execution === "computer" ? "(Said aloud in a live voice call, with work running on the connected computer." : "(Said aloud in a live voice call attached to this chat.",
        "Answer in one to three short spoken sentences.",
        pendingCount ? `${pendingCount} earlier request${pendingCount === 1 ? "" : "s"} from this call ${pendingCount === 1 ? "is" : "are"} still running.)` : ")",
      ].join(" "),
    ].join("\n");
    let request: VoiceChatRequest | null = null;
    try {
      request = await this.options.onPerformAction(text);
    } catch {
      request = null;
    }
    if (this.stopped) return;
    if (!request) {
      this.sendAppend("thinking", delegation.id, "Stella's chat could not accept that request. Tell the user briefly and ask them to try again.");
      return;
    }
    for (const pending of this.delegated) {
      if (!pending.superseded && transcript !== pending.transcript && transcript.startsWith(pending.transcript)) pending.superseded = true;
    }
    this.delegated.push({ delegationId: delegation.id, transcript, request, superseded: false });
    this.sendAppend("thinking", delegation.id, "Stella's orchestrator is handling this request. Keep the user company and wait for the result instead of answering it yourself.");
    if (clearlyEndsConversation(transcript)) this.closeAfterNextSpokenReply = true;
  }

  private sendAppend(kind: VoiceAppendKind, delegationId: string | null, content: string) {
    for (const chunk of splitVoiceAppendContent(content)) {
      this.appendSequence += 1;
      const eventId = `${this.requestId}:${kind}:${this.appendSequence}`;
      this.pendingAppends.set(eventId, kind);
      this.send(buildVoiceAppendEvent({ kind, eventId, delegationId, content: chunk }));
    }
  }

  private resolveAppendAck(event: Record<string, unknown>) {
    const ack = parseVoiceAppendAck(event);
    if (!ack) return;
    const kind = this.pendingAppends.get(ack.clientEventId);
    if (!kind) return;
    this.pendingAppends.delete(ack.clientEventId);
    if (ack.error) console.debug(`[phone-voice] ${kind} append rejected:`, ack.error);
  }

  private setMicrophoneMuted(muted: boolean) {
    this.appendSequence += 1;
    this.send(buildVoiceMicrophoneEvent({ eventId: `${this.requestId}:mic:${this.appendSequence}`, muted }));
  }

  private async closeLiveSession(): Promise<void> {
    if (!this.sessionLive || !this.channelOpen) return;
    this.sessionLive = false;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.sessionCloseWaiter === finish) this.sessionCloseWaiter = null;
        resolve();
      };
      const timer = setTimeout(finish, SESSION_CLOSE_DRAIN_MS);
      this.sessionCloseWaiter = finish;
      this.peer?.setMicrophone(false);
      this.setMicrophoneMuted(true);
      this.appendSequence += 1;
      this.send(buildVoiceCloseEvent(`${this.requestId}:close:${this.appendSequence}`));
    });
  }

  private send(event: Record<string, unknown>) {
    if (!this.channelOpen) return;
    this.peer?.send(JSON.stringify(event));
  }

  private clearDisconnectedTimer() {
    if (this.disconnectedTimer) clearTimeout(this.disconnectedTimer);
    this.disconnectedTimer = null;
  }

  private startLeaseReporting() {
    if (!this.token) return;
    this.scheduleLeaseExpiry(this.token.leaseExpiresAt);
    void this.reportLeaseEvent("heartbeat");
    this.heartbeatTimer = setInterval(() => void this.reportLeaseEvent("heartbeat"), LEASE_HEARTBEAT_MS);
  }

  private scheduleLeaseExpiry(leaseExpiresAt: number) {
    if (this.leaseExpiryTimer) clearTimeout(this.leaseExpiryTimer);
    this.leaseExpiryTimer = null;
    if (this.stopped) return;
    const remainingMs = Math.min(LEASE_MAX_LOCAL_LIFETIME_MS, leaseExpiresAt - serverNow());
    this.leaseExpiryTimer = setTimeout(
      () => {
        this.leaseExpiryTimer = null;
        if (this.stopped) return;
        this.publish({ ...DOWN, error: "This voice session expired. Start a new one to keep talking." });
        void this.stop("expired");
      },
      Math.max(0, remainingMs - LEASE_EXPIRY_SKEW_MS),
    );
  }

  private async reportLeaseEvent(event: VoiceLeaseEvent) {
    const token = this.token;
    if (!token) return;
    const { leaseId } = token;
    try {
      const response = await backendClient.call("voice.lease", { leaseId, event }, { timeoutMs: LEASE_REQUEST_TIMEOUT_MS });
      if (event !== "heartbeat" || this.stopped || this.token?.leaseId !== leaseId) return;
      if (response.directive === "continue" && response.leaseExpiresAt !== null) {
        this.token.leaseExpiresAt = response.leaseExpiresAt;
        this.scheduleLeaseExpiry(response.leaseExpiresAt);
        return;
      }
      await this.closeForLeaseLoss(response.reason);
    } catch {}
  }

  private async closeForLeaseLoss(reason: string | null) {
    if (this.stopped) return;
    this.stopped = true;
    this.stopEvent = "lost";
    this.leaseTerminalReported = true;
    this.publish({
      ...DOWN,
      error: reason === "session_expired" ? "This voice session expired. Start a new one to keep talking." : "This voice session was closed by Stella. Start a new one to keep talking.",
    });
    await this.releaseConnection();
  }

  private async reportLeaseTerminal(event: "ended" | "expired" | "lost") {
    if (this.leaseTerminalReported || !this.token) return;
    this.leaseTerminalReported = true;
    await this.reportLeaseEvent(event);
  }

  private async failConnection(message: string) {
    if (this.stopped) return;
    this.stopped = true;
    this.stopEvent = "lost";
    this.publish({ ...DOWN, error: message });
    await Promise.allSettled([this.releaseConnection(), this.reportLeaseTerminal("lost")]);
  }

  private async releaseConnection() {
    for (const timer of [this.leaseExpiryTimer, this.userSpeechTimer, this.assistantSpeechTimer]) if (timer) clearTimeout(timer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.clearDisconnectedTimer();
    this.sdpAbort?.abort();
    this.sdpAbort = null;
    this.heartbeatTimer = null;
    this.leaseExpiryTimer = null;
    this.userSpeechTimer = null;
    this.assistantSpeechTimer = null;
    this.channelWaiter?.finish(new Error("The realtime voice session ended during setup."));
    this.sessionStartWaiter?.finish(new Error("The realtime voice session ended during setup."));
    await this.closeLiveSession();
    this.channelOpen = false;
    this.peer?.close();
    this.peer = null;
  }
}

