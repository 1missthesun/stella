/// <reference path="./natives.d.ts" />
// What the React Native app left that only the JS can bring over. ios/…/LegacyMigration.swift
// stages its unsent messages (`stella-mobile.legacy-outbox.v1`: its AsyncStorage outboxes as they
// were, and the server it was using) before the JS starts; this writes each one into the outbox in
// its own format, under the same account, conversation and send id, so it goes out (or shows why it
// can't) as if it had been sent here, and a send the server already took isn't taken twice. The
// staged copy goes once every message is in the outbox; the server it belongs to finishes it when
// the app runs on that server.

import type { CloudExecutionSelection } from "@stella/contracts/agent-engine";
import { chatSendParts } from "@stella/contracts/pasted-text";
import { REMOTE_ACCOUNT_SCOPE } from "@stella/contracts/remote-conversations";
import { cloudConversationOutboxStorageKey, type PendingPrompt } from "@/features/cloud/conversation-outbox";
import { launchServer, storageScopeFor } from "./servers";

const STAGED_KEY = "stella-mobile.legacy-outbox.v1";
const RESULT_KEY = "stella-mobile.migration.v1";
const REMOTE_PREFIX = "stella:p2p:";
const CLIENT_MSG_ID = /^[A-Za-z0-9._:-]{8,64}$/;
const ENGINES = new Set(["stella", "anthropic", "chatgpt"]);

type Staged = { version: 1; scope: string; cloud?: string; p2p?: string };
type Persisted = Omit<PendingPrompt, "durable">;

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const execution = (value: unknown): CloudExecutionSelection | null => {
  const e = object(value);
  if (!e || !text(e.model) || !text(e.reasoningEffort)) return null;
  const engine = text(e.engine);
  return (ENGINES.has(engine) && e.provider === engine) || (engine === "provider" && text(e.provider))
    ? (e as unknown as CloudExecutionSelection)
    : null;
};

const executionTarget = (value: unknown): PendingPrompt["submission"]["executionTarget"] => {
  const t = object(value);
  if (t?.mode === "cloud" || t?.mode === "automatic") return { mode: t.mode };
  const deviceId = text(t?.deviceId);
  return t?.mode === "device" && deviceId ? { mode: "device", deviceId } : undefined;
};

/** One of the React Native app's outbox records (mobile/src/lib/desktop-chat-outbox-state.ts) as this outbox keeps it. */
const entryOf = (value: unknown): Persisted | null => {
  const r = object(value);
  const authority = object(r?.authority);
  const phase = object(r?.phase);
  const accountScope = text(authority?.accountScope);
  const ownerGeneration = text(authority?.ownerGeneration);
  const conversationId = text(authority?.conversationId);
  const clientMsgId = text(r?.sendId);
  // A cancel it had asked for is the person's last word on that message.
  if (!r || !accountScope || !ownerGeneration || !conversationId || !CLIENT_MSG_ID.test(clientMsgId) || phase?.kind === "cancelling") return null;
  const typed = typeof r.text === "string" ? r.text : "";
  const pastedTexts = Array.isArray(r.pastedTexts) ? r.pastedTexts.filter((p): p is string => typeof p === "string" && !!p.trim()) : [];
  const attachments = Array.isArray(r.attachments) ? r.attachments : [];
  let parts: ReturnType<typeof chatSendParts>;
  try {
    parts = chatSendParts({ typed, pastedTexts });
  } catch {
    parts = { prompt: typed.slice(0, 8_000), displayText: typed, pastedTexts: [] };
  }
  const displayText = (typeof r.displayText === "string" && r.displayText) || parts.displayText || typed;
  const send: PendingPrompt["send"] = attachments.length
    ? { kind: "not_sent", reason: "attachment", message: "Stella was updated before this message's attachments were sent. Attach them again." }
    : phase?.kind === "not_sent"
      ? { kind: "not_sent", reason: phase.reason === "network" || phase.reason === "storage" || phase.reason === "attachment" ? phase.reason : "rejected", message: "This message wasn't sent." }
      : { kind: "queued", cancelRequested: false };
  const createdAt = typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? Math.max(0, Math.trunc(r.createdAt)) : Date.now();
  const target = executionTarget(r.executionTarget);
  return {
    accountScope,
    ownerGeneration,
    clientMsgId,
    text: displayText.slice(0, 8_000),
    createdAtMs: createdAt,
    ...(Number.isSafeInteger(r.sequence) ? { order: r.sequence as number } : {}),
    ...(Number.isSafeInteger(r.sentAfterSequence) ? { sentAfterSequence: r.sentAfterSequence as number } : {}),
    conversationId,
    turnId: null,
    dispatchId: null,
    send,
    submission: {
      requestedConversationId: conversationId,
      prompt: parts.prompt,
      imagePaths: [],
      attachments: [],
      ...(parts.context ? { context: parts.context } : {}),
      locale: null,
      execution: execution(r.execution),
      ...(target ? { executionTarget: target } : {}),
    },
  };
};

const records = (raw: string | undefined): unknown[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** Puts the React Native app's unsent messages into the outbox, once, on the server it was using. */
export const importLegacyOutbox = () => {
  const raw = __native.storageGet(STAGED_KEY);
  if (!raw) return;
  let staged: Staged;
  try {
    staged = JSON.parse(raw) as Staged;
  } catch {
    __native.storageRemove(STAGED_KEY);
    return;
  }
  if (staged.scope !== (storageScopeFor(launchServer.id) ?? "")) return;
  let moved = 0;
  for (const record of [...records(staged.cloud), ...records(staged.p2p)]) {
    const entry = entryOf(record);
    if (!entry) continue;
    const key = (entry.accountScope === REMOTE_ACCOUNT_SCOPE ? REMOTE_PREFIX : "") + cloudConversationOutboxStorageKey(entry);
    const value = JSON.stringify({ version: 2, entry });
    try {
      if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, value);
      if (window.localStorage.getItem(key) === null) return;
      moved += 1;
    } catch {
      return;
    }
  }
  __native.storageRemove(STAGED_KEY);
  if (moved) console.info(`[phone] carried over ${moved} unsent message(s) from the earlier app`);
};

/**
 * Whether the React Native app's paired computers couldn't come over, for the pairing screen to
 * say so. Once a computer is paired again it never says it again.
 */
export const pairAgainAfterUpdate = (hasComputers = false): boolean => {
  const raw = __native.storageGet(RESULT_KEY);
  if (!raw) return false;
  try {
    const result = JSON.parse(raw) as { pairAgain?: boolean };
    if (result.pairAgain !== true) return false;
    if (hasComputers) {
      __native.storageSet(RESULT_KEY, JSON.stringify({ ...result, pairAgain: false }));
      return false;
    }
    return true;
  } catch {
    return false;
  }
};
