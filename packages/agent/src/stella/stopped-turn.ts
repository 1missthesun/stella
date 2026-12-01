/**
 * A turn the user stopped stays withdrawn. pi-durable leaves a stopped reply out of the model's context (an `aborted`
 * answer, or none at all), so without a word about it the request it was answering reads as still unanswered, and
 * the next turn (a background command's wake-up, an agent's report, the user's next message) carries it out after
 * all. This entry says so where the turn stopped: the model reads it, the chat never shows it (only `pi.*` entries
 * become chat records), and the journal mirror doesn't copy it; a brain that imports another's stopped turn writes
 * its own from the journal's `canceled` turn record.
 */
import type { TextContent, UserMessage } from "@earendil-works/pi-ai";
import { defineEntry, type ConversationId, type EntryDraft, type Tx } from "@earendil-works/pi-durable";

export const StoppedTurnEntry = defineEntry("stella.turn-stopped");

export const STOPPED_TURN_TEXT =
  "<system-reminder>The user stopped this turn before it finished. What they asked for in it is withdrawn: don't do it, finish it or offer it later (in a wake-up, after a report or alongside their next message) unless they ask for it again.</system-reminder>";

const stoppedTurnNote = (timestamp: number): UserMessage => ({
  role: "user",
  content: [{ type: "text", text: STOPPED_TURN_TEXT, stella: { hidden: true } } as TextContent],
  timestamp,
});

/** The note as an entry; `journalSeq` when it comes from another brain's `canceled` turn record. */
export const stoppedTurnEntry = (timestamp: number, journalSeq?: number): EntryDraft => ({
  kind: StoppedTurnEntry.kind,
  model: [stoppedTurnNote(timestamp)],
  ...(journalSeq === undefined ? {} : { data: { journalSeq } }),
});

/**
 * Whether the transcript already ends in the note, so a second stop of the same turn adds nothing. Read it before the
 * commit writes anything: a pi-durable transaction can't read its tables after its first write.
 */
export async function endsStopped(tx: Tx, conversationId: ConversationId): Promise<boolean> {
  const latest = await tx.latestEntryId(conversationId);
  return latest !== undefined && (await tx.entry(latest))?.kind === StoppedTurnEntry.kind;
}
