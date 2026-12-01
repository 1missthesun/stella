// The journal of a chat kept on this computer: the cloud journal's records, seqs and turns, in a file
// here. journalMirror writes it exactly as it writes a cloud chat's journal, and a paired device reads
// it over the device link with the cloud's conversation protocol, so both paths share one model.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { JournalHubHead } from "@stella/contracts/conversation-channel";
import type {
  JournalMessageRecord,
  JournalRecord,
  JournalTurnRecord,
  LiveTurnSnapshot,
  ServerFrame,
  TurnPhase,
} from "@stella/contracts/conversation-protocol";
import type { DesktopJournal, JournalReadRecord } from "./desktop-journal.ts";

type Extra = { appendId?: string; localTurnId?: string; leaseToken?: string };
type Stored = JournalRecord & Extra;
type Unsequenced<T> = T extends unknown ? Omit<T, "seq" | "createdAtMs"> : never;
type Draft = Unsequenced<JournalMessageRecord | JournalTurnRecord> & Extra & { createdAtMs?: number };

type Book = {
  file: string;
  epoch: number;
  records: Stored[];
  appendIds: Set<string>;
  turns: Map<string, { turnId: string; leaseToken: string; promptSeq?: number; ended: boolean }>;
  live: Map<string, LiveTurnSnapshot>;
  fresh: boolean;
};

export type LocalJournalChange =
  | { conversationId: string; records: JournalRecord[] }
  | { conversationId: string; frame: Extract<ServerFrame, { type: "tool" | "hold" }> };

const READ_PAGE = 500;
const LOCAL_GENERATION = "local";

const publicRecord = ({ appendId: _a, localTurnId: _l, leaseToken: _t, ...record }: Stored): JournalRecord => record;

export function localJournals(options: { dir: string; deviceId: string; report(error: unknown): void }) {
  const books = new Map<string, Book>();
  const listeners = new Set<(change: LocalJournalChange) => void>();
  const emit = (change: LocalJournalChange) => {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (error) {
        options.report(error);
      }
    }
  };

  const book = (conversationId: string): Book => {
    const known = books.get(conversationId);
    if (known) return known;
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    const file = join(options.dir, `${encodeURIComponent(conversationId)}.jsonl`);
    const opened: Book = { file, epoch: 0, records: [], appendIds: new Set(), turns: new Map(), live: new Map(), fresh: false };
    let raw = "";
    try {
      raw = readFileSync(file, "utf8");
    } catch {}
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let value: Stored | { epoch: number };
      try {
        value = JSON.parse(line) as Stored | { epoch: number };
      } catch {
        continue;
      }
      if (!("seq" in value)) {
        opened.epoch = value.epoch;
        continue;
      }
      if (value.seq !== (opened.records.at(-1)?.seq ?? 0) + 1) continue;
      opened.records.push(value);
      if (value.appendId) opened.appendIds.add(value.appendId);
      if (value.localTurnId && value.leaseToken) {
        opened.turns.set(value.localTurnId, {
          turnId: value.turnId,
          leaseToken: value.leaseToken,
          ...(value.kind === "message" && !value.hidden ? { promptSeq: value.seq } : {}),
          ended: false,
        });
      }
      if (value.kind === "turn" && value.phase !== "started" && value.localTurnId) {
        const turn = opened.turns.get(value.localTurnId);
        if (turn) turn.ended = true;
      }
    }
    for (const turn of opened.turns.values()) if (!turn.ended) opened.live.set(turn.turnId, { turnId: turn.turnId, tools: [] });
    if (!opened.epoch) {
      opened.epoch = Date.now();
      opened.fresh = true;
      appendFileSync(file, `${JSON.stringify({ epoch: opened.epoch })}\n`, { mode: 0o600 });
    }
    books.set(conversationId, opened);
    return opened;
  };

  const append = (conversationId: string, drafts: Draft[]) => {
    const opened = book(conversationId);
    const now = Date.now();
    const written: Stored[] = [];
    let seq = opened.records.at(-1)?.seq ?? 0;
    for (const draft of drafts) {
      seq += 1;
      written.push({ ...draft, seq, createdAtMs: draft.createdAtMs ?? now });
    }
    appendFileSync(opened.file, written.map((record) => `${JSON.stringify(record)}\n`).join(""));
    opened.records.push(...written);
    for (const record of written) if (record.appendId) opened.appendIds.add(record.appendId);
    emit({ conversationId, records: written.map(publicRecord) });
    return written;
  };

  const messagePayload = (payloadJson: string): Record<string, unknown> => {
    const value = JSON.parse(payloadJson) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  };

  const journal = (conversationId: string): DesktopJournal => {
    const turnIdOf = (localTurnId: string) => `desktop:${options.deviceId}:${localTurnId}`;
    const appendOnce = (appendId: string, drafts: Draft[]) => {
      if (book(conversationId).appendIds.has(appendId)) return;
      append(conversationId, drafts.map((draft, index) => (index === 0 ? { ...draft, appendId } : draft)));
    };
    return {
      deviceId: options.deviceId,
      soleWriter: true,
      start: async () => ({ contextStartSeq: (book(conversationId).records.at(-1)?.seq ?? 0) + 1 }),
      publishCheckpoint: async () => undefined,
      read: async (afterSeq) => {
        const records = book(conversationId).records.filter((record) => record.seq > afterSeq).slice(0, READ_PAGE);
        return {
          records: records.map((record) => publicRecord(record) as JournalReadRecord),
          complete: records.length < READ_PAGE,
        };
      },
      ownTurn: () => true,
      begin: async (turn) => {
        const opened = book(conversationId);
        const known = opened.turns.get(turn.localTurnId);
        if (known) {
          return { leaseToken: known.leaseToken, ownerGeneration: LOCAL_GENERATION, ...(known.promptSeq ? { promptSeq: known.promptSeq } : {}) };
        }
        const turnId = turnIdOf(turn.localTurnId);
        const leaseToken = randomUUID();
        const [prompt] = append(conversationId, [
          {
            kind: "message",
            turnId,
            role: "user",
            hidden: turn.hidden,
            ...(turn.clientMsgId && turn.clientMsgId !== turn.localTurnId ? { clientMsgId: turn.clientMsgId } : {}),
            payload: messagePayload(turn.userMessageJson),
            localTurnId: turn.localTurnId,
            leaseToken,
          },
          { kind: "turn", turnId, phase: "started", lane: "chat", source: "desktop" },
        ]);
        const promptSeq = turn.hidden ? undefined : prompt!.seq;
        opened.turns.set(turn.localTurnId, { turnId, leaseToken, ...(promptSeq ? { promptSeq } : {}), ended: false });
        opened.live.set(turnId, { turnId, tools: [] });
        return { leaseToken, ownerGeneration: LOCAL_GENERATION, ...(promptSeq ? { promptSeq } : {}) };
      },
      finish: async (turn) => {
        const opened = book(conversationId);
        const known = opened.turns.get(turn.localTurnId);
        if (!known || known.ended || known.leaseToken !== turn.leaseToken) return;
        known.ended = true;
        opened.live.delete(known.turnId);
        append(conversationId, [
          ...turn.records.map((record) => ({
            kind: "message" as const,
            turnId: known.turnId,
            role: record.role,
            hidden: false,
            payload: messagePayload(record.payloadJson),
          })),
          {
            kind: "turn" as const,
            turnId: known.turnId,
            phase: turn.phase as TurnPhase,
            ...(turn.notice ? { notice: turn.notice } : {}),
            ...(turn.safeguard ? { safeguard: turn.safeguard } : {}),
            localTurnId: turn.localTurnId,
          },
        ]);
      },
      finishOutcome: () => ({ s: "delivered" }),
      tools: (update) => {
        const opened = book(conversationId);
        const known = opened.turns.get(update.localTurnId);
        if (!known || known.ended || known.leaseToken !== update.leaseToken) return;
        const live = opened.live.get(known.turnId) ?? { turnId: known.turnId, tools: [] };
        for (const tool of update.tools) {
          live.tools = [
            ...live.tools.filter((held) => held.toolCallId !== tool.toolCallId),
            { toolCallId: tool.toolCallId, name: tool.name, phase: tool.phase, ...(tool.isError ? { isError: true } : {}) },
          ];
          emit({
            conversationId,
            frame: {
              type: "tool",
              turnId: known.turnId,
              toolCallId: tool.toolCallId,
              name: tool.name,
              phase: tool.phase,
              ...(tool.isError ? { isError: true } : {}),
            },
          });
        }
        opened.live.set(known.turnId, live);
      },
      hold: (update) => {
        const opened = book(conversationId);
        const known = opened.turns.get(update.localTurnId);
        if (!known || known.ended || known.leaseToken !== update.leaseToken) return;
        const { hold: _was, ...live } = opened.live.get(known.turnId) ?? { turnId: known.turnId, tools: [] };
        opened.live.set(known.turnId, update.hold ? { ...live, hold: update.hold } : live);
        emit({ conversationId, frame: { type: "hold", turnId: known.turnId, hold: update.hold } });
      },
      appendVoice: async (said) => {
        appendOnce(said.appendId, [
          { kind: "message", turnId: `voice:${options.deviceId}:${said.appendId}`, role: said.role, hidden: said.hidden, payload: messagePayload(said.payloadJson) },
        ]);
      },
      appendNote: async ({ appendId, payloadJson }) => {
        appendOnce(appendId, [{ kind: "message", turnId: `note:${appendId}`, role: "user", hidden: true, payload: messagePayload(payloadJson) }]);
      },
      appendHistory: async ({ appendId, records }) => {
        appendOnce(
          appendId,
          records.map((record) => {
            const payload = messagePayload(record.payloadJson);
            const at = typeof payload.timestamp === "number" && Number.isFinite(payload.timestamp) ? payload.timestamp : undefined;
            return { kind: "message" as const, turnId: `import:${appendId}`, role: record.role, hidden: false, payload, ...(at ? { createdAtMs: at } : {}) };
          }),
        );
      },
      takeFresh: () => {
        const opened = book(conversationId);
        const fresh = opened.fresh;
        opened.fresh = false;
        return fresh;
      },
    };
  };

  return {
    journal,
    head(conversationId: string): JournalHubHead {
      const opened = book(conversationId);
      const live = [...opened.live.values()].at(-1) ?? null;
      return {
        epoch: opened.epoch,
        headSeq: opened.records.at(-1)?.seq ?? 0,
        floorSeq: opened.records[0]?.seq ?? 1,
        title: "",
        activity: live ? "running" : "idle",
        live,
        agents: [],
      };
    },
    range(conversationId: string, fromSeq: number, toSeq: number, limit: number): JournalRecord[] {
      if (fromSeq > toSeq) return [];
      const records = book(conversationId).records;
      const first = records[0]?.seq ?? 1;
      return records.slice(Math.max(0, fromSeq - first), Math.max(0, toSeq - first + 1)).slice(0, limit).map(publicRecord);
    },
    /** The turn a device asked to stop, as this computer knows it. */
    turnOf(conversationId: string, turnId: string) {
      return [...book(conversationId).turns.values()].find((turn) => turn.turnId === turnId && !turn.ended) ?? null;
    },
    subscribe(listener: (change: LocalJournalChange) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type LocalJournals = ReturnType<typeof localJournals>;
