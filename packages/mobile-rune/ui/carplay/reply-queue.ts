// Which of the chat's replies the car reads aloud, in order (packages/mobile's reply-queue.ts,
// 1.0.49): each new reply once, after its text has stopped changing, the same words not twice in
// a row, and a long reply's first sentence on its own so the voice starts sooner.

import { steadyNow } from "@stella/contracts/server-clock";
import type { MessageRecord } from "@stella/contracts/local-chat";

const SETTLE_MS = 700;
const REPEAT_WINDOW_MS = 15_000;
const FIRST_PART_MIN = 12;
const FIRST_PART_MAX = 220;

export type QueuedReply = { id: string; text: string; source: string };

/** A reply the chat shows: an assistant message with words (not one spoken in a live call). */
export type Reply = { id: string; text: string; final: boolean };

type Payload = { text?: unknown; source?: unknown; metadata?: { runtime?: { isStreaming?: unknown } } };

export function replyOf(message: MessageRecord): Reply | null {
  if (message.type !== "assistant_message") return null;
  const payload = (message.payload ?? {}) as Payload;
  if (payload.source === "voice") return null;
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!text) return null;
  return { id: message._id, text, final: payload.metadata?.runtime?.isStreaming !== true };
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

export function splitForSpeech(id: string, text: string): QueuedReply[] {
  const source = normalize(text);
  const match = /^[\s\S]+?[.!?…](?=\s)/u.exec(text);
  const head = match?.[0].trim() ?? "";
  const tail = match ? text.slice(match[0].length).trim() : "";
  if (head.length < FIRST_PART_MIN || head.length > FIRST_PART_MAX || !tail) return [{ id, text, source }];
  return [
    { id: `${id}#1`, text: head, source },
    { id: `${id}#2`, text: tail, source },
  ];
}

export class ReplyQueue {
  /** Off while listening: replies that land meanwhile are heard as known, not read over the driver. */
  accepting = true;
  private known = new Set<string>();
  private settling = new Map<string, { text: string; since: number }>();
  private spoken = new Map<string, number>();
  private queue: QueuedReply[] = [];

  markAllKnown(replies: readonly Reply[]) {
    for (const reply of replies) {
      this.known.add(reply.id);
      this.settling.delete(reply.id);
    }
  }

  clear() {
    this.queue = [];
  }

  /**
   * Queues the replies not heard before that came after the newest known one (older history paged
   * into view is never read as new); the ms to look again when one is still settling, else null.
   */
  scan(replies: readonly Reply[], turnRunning: boolean): number | null {
    const now = steadyNow();
    let waiting = false;
    let lastKnown = -1;
    replies.forEach((reply, index) => {
      if (this.known.has(reply.id)) lastKnown = index;
    });
    for (const [index, reply] of replies.entries()) {
      if (this.known.has(reply.id)) continue;
      if (index < lastKnown) {
        this.known.add(reply.id);
        continue;
      }
      if (!this.accepting) {
        this.known.add(reply.id);
        continue;
      }
      if (!reply.final) {
        waiting = true;
        continue;
      }
      if (turnRunning) {
        const seen = this.settling.get(reply.id);
        if (!seen || seen.text !== reply.text) {
          this.settling.set(reply.id, { text: reply.text, since: now });
          waiting = true;
          continue;
        }
        if (now - seen.since < SETTLE_MS) {
          waiting = true;
          continue;
        }
      }
      this.known.add(reply.id);
      this.settling.delete(reply.id);
      const source = normalize(reply.text);
      const spokenAt = this.spoken.get(source);
      if (spokenAt !== undefined && now - spokenAt < REPEAT_WINDOW_MS) continue;
      if (this.queue.some((queued) => queued.source === source)) continue;
      this.queue.push(...splitForSpeech(reply.id, reply.text));
    }
    return waiting ? SETTLE_MS : null;
  }

  push(id: string, text: string) {
    this.queue.push(...splitForSpeech(id, text));
  }

  next(): QueuedReply | null {
    const reply = this.queue.shift() ?? null;
    if (reply) this.spoken.set(reply.source, steadyNow());
    return reply;
  }

  peek(): QueuedReply | null {
    return this.queue[0] ?? null;
  }
}
