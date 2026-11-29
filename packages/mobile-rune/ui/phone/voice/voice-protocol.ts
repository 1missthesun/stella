// The live voice session's wire protocol and chat glue, as packages/mobile's
// realtime-voice-protocol.ts, over the shared chat's records (MessageRecord / TaskItem) in place
// of the React Native app's chat model.

import {
  VOICE_APPEND_MAX_CHARS,
  VOICE_HISTORY_MAX_CHARS,
  VOICE_HISTORY_MAX_MESSAGES,
  VOICE_INSTRUCTIONS_MAX_CHARS,
  type VoiceHistoryMessage,
} from "@stella/contracts/backend/voice";
import type { MessageRecord } from "@stella/contracts/local-chat";
import type { TaskItem } from "@/features/chat/lib/event-transforms";
import { assistantOwnerId } from "@/features/chat/lib/message-order";

export type VoicePhase = "connecting" | "listening" | "user-speaking" | "assistant-speaking" | "error";
export type VoiceExecution = "phone" | "computer";
export type VoiceAppendKind = "commentary" | "thinking" | "instructions";

const MAX_HISTORY_MESSAGE_CHARS = 1_200;

const asRecord = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const asString = (value: unknown): string => (typeof value === "string" ? value : "");
const asNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const normalizeText = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

const spokenConversationBrief = [
  "You are Stella's voice, the spoken half of the World's best Personal AI Assistant and Secretary.",
  "You own this conversation end to end: listen, answer, and keep it flowing naturally. Sound warm, direct and concise, and keep most turns to one to three short sentences.",
  "Speak plainly. Never read markdown, file paths, URLs or technical identifiers aloud unless the user asks for them.",
  "Stella's text orchestrator does all reasoning, tool use and actions. Delegate anything that needs current information, the user's data, or a change in the world, then say one short line so the user knows you are on it.",
  "Never invent a result or claim work is finished. Only report work that has come back to you.",
  "Stay quiet for background noise, filler and unfinished sentences.",
  "When the user clearly says goodbye, give one short farewell and stop.",
];

export const buildVoiceSessionInstructions = (execution: VoiceExecution): string =>
  [
    ...spokenConversationBrief,
    execution === "computer"
      ? "Delegated work runs on the user's connected computer, with its files, apps and tools."
      : "Delegated work runs in Stella's cloud, attached to the chat the user opened this call from.",
  ]
    .join("\n")
    .trim()
    .slice(0, VOICE_INSTRUCTIONS_MAX_CHARS);

export const messageText = (message: MessageRecord): string => asString(message.payload?.text);

/** The chat so far, newest kept, within the session's limits. */
export const buildVoiceHistory = (messages: readonly MessageRecord[]): VoiceHistoryMessage[] => {
  const kept: VoiceHistoryMessage[] = [];
  let chars = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.type !== "user_message" && message.type !== "assistant_message") continue;
    if (asRecord(message.payload?.ui)?.visibility === "hidden") continue;
    const text = normalizeText(messageText(message)).slice(0, MAX_HISTORY_MESSAGE_CHARS);
    if (!text) continue;
    if (kept.length >= VOICE_HISTORY_MAX_MESSAGES || chars + text.length > VOICE_HISTORY_MAX_CHARS) break;
    chars += text.length;
    kept.push({ role: message.type === "user_message" ? "user" : "assistant", text });
  }
  return kept.reverse();
};

export const splitVoiceAppendContent = (content: string): string[] => {
  const text = content.trim();
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += VOICE_APPEND_MAX_CHARS) chunks.push(text.slice(index, index + VOICE_APPEND_MAX_CHARS));
  return chunks;
};

export const buildVoiceAppendEvent = (o: { kind: VoiceAppendKind; eventId: string; delegationId: string | null; content: string }) => ({
  type: `session.${o.kind}.append`,
  event_id: o.eventId,
  delegation_id: o.delegationId,
  content: o.content,
});

export const buildVoiceMicrophoneEvent = (o: { eventId: string; muted: boolean }) => ({
  type: o.muted ? "session.input_audio.mute" : "session.input_audio.unmute",
  event_id: o.eventId,
});

export const buildVoiceCloseEvent = (eventId: string) => ({ type: "session.close", event_id: eventId });

export const parseVoiceDelegationCreated = (event: Record<string, unknown>): { id: string } | null => {
  const id = asString(asRecord(event.delegation)?.id);
  return id ? { id } : null;
};

export type VoiceTranscriptFragment = { role: "user" | "assistant"; delta: string; startMs: number | null; endMs: number | null };

const TRANSCRIPT_DELTA_ROLES: Record<string, "user" | "assistant"> = {
  "session.input_transcript.delta": "user",
  "session.output_transcript.delta": "assistant",
};

export const parseVoiceTranscriptDelta = (event: Record<string, unknown>): VoiceTranscriptFragment | null => {
  const role = TRANSCRIPT_DELTA_ROLES[asString(event.type)];
  const delta = asString(event.delta);
  if (!role || !delta) return null;
  return { role, delta, startMs: asNumber(event.start_ms), endMs: asNumber(event.end_ms) };
};

const APPEND_ACK_TYPES = new Set(["session.commentary.appended", "session.thinking.appended", "session.instructions.appended"]);

export const parseVoiceAppendAck = (event: Record<string, unknown>): { clientEventId: string; error: string | null } | null => {
  const type = asString(event.type);
  const error = asRecord(event.error);
  const clientEventId = asString(event.client_event_id) || asString(error?.client_event_id) || asString(error?.event_id);
  if (!clientEventId) return null;
  const failed = !APPEND_ACK_TYPES.has(type) && (type === "error" || type.endsWith(".error") || type.endsWith(".failed"));
  if (!failed && !APPEND_ACK_TYPES.has(type)) return null;
  return { clientEventId, error: failed ? realtimeErrorMessage(event) : null };
};

export const realtimeErrorMessage = (event: Record<string, unknown>): string =>
  normalizeText(asRecord(event.error)?.message) || normalizeText(event.message) || "The voice connection was interrupted. Try again.";

export class VoiceTranscriptAccumulator {
  private buffer = "";
  private lastEndMs: number | null = null;

  append(fragment: VoiceTranscriptFragment): string {
    if (fragment.startMs !== null && this.lastEndMs !== null && fragment.startMs < this.lastEndMs) this.buffer = "";
    this.buffer += fragment.delta;
    if (fragment.endMs !== null) this.lastEndMs = fragment.endMs;
    return this.text;
  }

  get text(): string {
    return this.buffer.trim().replace(/\s+/g, " ");
  }

  take(): string {
    const text = this.text;
    this.buffer = "";
    this.lastEndMs = null;
    return text;
  }
}

/** A request the call handed to the chat: the message it sent, and when. */
export type VoiceChatRequest = { text: string; sentAt: number };

const SENT_SLACK_MS = 60_000;

/**
 * What the chat answered to `request`, once it has finished: the reply to the message it sent,
 * or what the tasks that reply started came back with (packages/mobile's findVoiceActionCompletion).
 * Null while the reply or any of its tasks is still running.
 */
export const findVoiceRequestCompletion = (messages: readonly MessageRecord[], request: VoiceChatRequest, tasks: readonly TaskItem[]): { text: string; failed: boolean } | null => {
  let userIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.type === "user_message" && messageText(message) === request.text && message.timestamp >= request.sentAt - SENT_SLACK_MS) {
      userIndex = index;
      break;
    }
  }
  if (userIndex < 0) return null;
  const user = messages[userIndex]!;
  const replies: MessageRecord[] = [];
  for (const message of messages.slice(userIndex + 1)) {
    if (message.type === "user_message" && !assistantOwnerId(message)) {
      if (replies.length) break;
      continue;
    }
    if (message.type !== "assistant_message") continue;
    const owner = assistantOwnerId(message);
    if (owner && owner !== user._id) continue;
    replies.push(message);
  }
  const reply = replies[replies.length - 1];
  if (!reply) return null;
  const owned = tasks.filter((task) => task.startedAtMs >= user.timestamp - 1_000 && !task.parentAgentId);
  if (owned.some((task) => task.status === "running")) return null;
  const failedTask = owned.some((task) => task.status === "error" || task.status === "canceled");
  const taskSummary = owned
    .map((task) => `${task.description}: ${normalizeText(task.outputPreview ?? task.assistantMessages?.at(-1) ?? "") || task.status}`)
    .join("; ");
  const text = replies.map((message) => normalizeText(messageText(message))).filter(Boolean).join(" ");
  return {
    text: taskSummary || text || "The task completed in the attached chat.",
    failed: reply.payload?.stopped === true || Boolean(reply.payload?.sendFailed) || failedTask,
  };
};
