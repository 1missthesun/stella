import { journalAgents, type JournalAgent } from "@stella/contracts/agent-titles";
import { completeJournalWindowRecords } from "@stella/contracts/conversation-journal-projection";
import type { JournalRecord } from "@stella/contracts/conversation-protocol";
import {
  releasedJournalFacts,
  withReleasedAgents,
  type JournalMessageProjection,
  type ReleasedJournalFacts,
} from "./journal-message-records";

/**
 * How much history a chat holds at its end: once it holds more than `above` records, it may go back
 * to its newest `keep` (or a little more, to start where nothing near the end would change).
 */
export type HistoryBound = { keep: number; above: number };

/** A release lets go of at least a page of history, or none. */
const MIN_RELEASED_RECORDS = 200;
/** How many starts are tried when the first would change what the chat shows. */
const MAX_STARTS_TRIED = 8;
/**
 * A card-only turn (a view's versions, an agent's lifecycle) may outlive the start of the window and
 * lose its earlier cards, as it does in any freshly opened window, but only this many records or more
 * above the end, so its row moves nowhere the reader is.
 */
const SETTLED_RECORDS = 200;

type TurnSpan = { indexes: number[]; cardOnly: boolean };

const turnSpans = (records: readonly JournalRecord[]): Map<string, TurnSpan> => {
  const spans = new Map<string, TurnSpan>();
  records.forEach((record, index) => {
    const span = spans.get(record.turnId);
    if (span) {
      span.indexes.push(index);
      span.cardOnly &&= record.kind === "card";
    } else {
      spans.set(record.turnId, { indexes: [index], cardOnly: record.kind === "card" });
    }
  });
  return spans;
};

/**
 * The turns a window starting at `start` would cut through, or null when one of them can't be cut:
 * it has messages, or what it keeps comes within `SETTLED_RECORDS` of the end.
 */
const turnsCutAt = (spans: ReadonlyMap<string, TurnSpan>, start: number, length: number): Set<string> | null => {
  const cut = new Set<string>();
  for (const [turnId, { indexes, cardOnly }] of spans) {
    if (indexes[0]! >= start || indexes.at(-1)! < start) continue;
    if (!cardOnly) return null;
    const firstKept = indexes.find((index) => index >= start)!;
    if (length - firstKept < SETTLED_RECORDS) return null;
    cut.add(turnId);
  }
  return cut;
};

const sameAgent = (left: JournalAgent, right: JournalAgent | undefined): boolean =>
  right !== undefined && left.title === right.title && left.status === right.status;

export type HistoryRelease = { fromSeq: number; released: ReleasedJournalFacts };

/**
 * Where the window `records` can go back to under `bound`, and what the chat must keep knowing once
 * it has; null when they hold no more than it allows or no start lets go of a page while leaving what
 * the chat shows as it is: every kept turn's messages (the chat's own `projection`) but card-only turns
 * settled far above the end, and every agent's title and status.
 */
export const boundedHistoryRelease = (
  records: readonly JournalRecord[],
  hasOlder: boolean,
  bound: HistoryBound,
  projection: JournalMessageProjection,
  released: ReleasedJournalFacts | undefined,
): HistoryRelease | null => {
  if (records.length <= bound.above) return null;
  const spans = turnSpans(records);
  let known: ReleasedJournalFacts | undefined;
  let tried = 0;
  for (let start = records.length - bound.keep; start >= MIN_RELEASED_RECORDS && tried < MAX_STARTS_TRIED; start -= 1) {
    const cut = turnsCutAt(spans, start, records.length);
    if (!cut) continue;
    tried += 1;
    const window = completeJournalWindowRecords(records.slice(start), true);
    const dropsLeadingTurn = window.length < records.length - start && !cut.has(records[start]!.turnId);
    known ??= releasedJournalFacts(completeJournalWindowRecords(records, hasOlder), released);
    if (dropsLeadingTurn || !projection.keepsEveryTurn(window, cut, known)) continue;
    const agents = withReleasedAgents(journalAgents(window), known.agents);
    let same = true;
    for (const [threadId, agent] of known.agents) {
      if (sameAgent(agent, agents.get(threadId))) continue;
      same = false;
      break;
    }
    if (same) return { fromSeq: records[start]!.seq, released: known };
  }
  return null;
};
