import type { CloudExecutionSelection } from "@stella/contracts/agent-engine";
import { parseCloudModelSelection } from "./cloud-model-selection";
import type { ChatMessage } from "../types";
import type { AutomaticExecutionTarget } from "./execution-placement";
import type { NotSentReason } from "./chat-send-state";
import { withAttachmentPreamble } from "@stella/contracts/chat-attachments";
import {
  chatSendParts,
  toPastedTextDescriptor,
  type ChatSendParts,
} from "@stella/contracts/pasted-text";
import { TURN_CONTEXT_TEXT_MAX_CHARS } from "@stella/contracts/turn-plane/turn-start";
import { parseRemoteConversationId } from "@stella/contracts/p2p";
import { REMOTE_ACCOUNT_SCOPE } from "@stella/contracts/remote-conversations";

export type DesktopChatOutboxAttachment = {
  path: string;
  name: string;
  kind: "image" | "file";
  previewUri?: string;
  upload?: { id: string; uri: string; mimeType: string; sizeBytes: number };
};

const parseUpload = (
  value: unknown,
): DesktopChatOutboxAttachment["upload"] | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id : "";
  const uri = typeof record.uri === "string" ? record.uri : "";
  const mimeType = typeof record.mimeType === "string" ? record.mimeType : "";
  const sizeBytes = finiteNumber(record.sizeBytes) ?? 0;
  if (!id || !uri || id.length > 2_000 || uri.length > 4_000) return undefined;
  return {
    id,
    uri,
    mimeType: mimeType || "application/octet-stream",
    sizeBytes,
  };
};

export type DesktopChatOutboxAuthority = {
  accountScope: string;
  ownerGeneration: string;
  conversationId: string;
};

export type DesktopChatOutboxPhase =
  | { kind: "pending" }
  | { kind: "cancelling"; cancelRequestId: string; requestedAt: number }
  | { kind: "not_sent"; reason: NotSentReason };

export type DesktopChatOutboxRecord = {
  sendId: string;
  userMessageId: string;
  userMessageEventId?: string;
  structuredAttachments?: true;
  text: string;
  displayText: string;
  pastedTexts?: string[];
  createdAt: number;
  sentAfterSequence?: number;
  sequence: number;
  attachments: DesktopChatOutboxAttachment[];
  executionTarget?: AutomaticExecutionTarget;
  execution?: CloudExecutionSelection;
  authority?: DesktopChatOutboxAuthority;
  phase: DesktopChatOutboxPhase;
};

const NOT_SENT_REASONS: ReadonlySet<string> = new Set<NotSentReason>([
  "storage",
  "attachment",
  "rejected",
  "network",
]);

const parsePhase = (record: Record<string, unknown>): DesktopChatOutboxPhase => {
  const phase =
    record.phase && typeof record.phase === "object"
      ? (record.phase as Record<string, unknown>)
      : null;
  if (
    phase?.kind === "cancelling" &&
    typeof phase.cancelRequestId === "string" &&
    phase.cancelRequestId.trim()
  ) {
    return {
      kind: "cancelling",
      cancelRequestId: phase.cancelRequestId.trim(),
      requestedAt: finiteNumber(phase.requestedAt) ?? 0,
    };
  }
  if (
    phase?.kind === "not_sent" &&
    typeof phase.reason === "string" &&
    NOT_SENT_REASONS.has(phase.reason)
  ) {
    return { kind: "not_sent", reason: phase.reason as NotSentReason };
  }
  if (
    !phase &&
    typeof record.cancelRequestId === "string" &&
    record.cancelRequestId.trim()
  ) {
    return {
      kind: "cancelling",
      cancelRequestId: record.cancelRequestId.trim(),
      requestedAt: finiteNumber(record.cancelRequestedAt) ?? 0,
    };
  }
  return { kind: "pending" };
};

export const desktopChatOutboxPrompt = (
  record: Pick<DesktopChatOutboxRecord, "text" | "attachments" | "structuredAttachments">,
): string => record.structuredAttachments === true
  ? record.text
  : withAttachmentPreamble(record.text, record.attachments.map((entry) => entry.path));

export const desktopChatOutboxSendParts = (
  record: Pick<
    DesktopChatOutboxRecord,
    "text" | "attachments" | "structuredAttachments" | "pastedTexts"
  >,
): ChatSendParts =>
  chatSendParts({
    typed: desktopChatOutboxPrompt(record),
    pastedTexts: record.pastedTexts ?? [],
  });

const parsePastedTexts = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const texts = value.filter(
    (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
  );
  const total = texts.reduce((sum, entry) => sum + entry.length, 0);
  return total <= TURN_CONTEXT_TEXT_MAX_CHARS ? texts : [];
};

const finiteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const parseAuthority = (
  value: unknown,
): DesktopChatOutboxAuthority | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const accountScope =
    typeof record.accountScope === "string" ? record.accountScope.trim() : "";
  const ownerGeneration =
    typeof record.ownerGeneration === "string"
      ? record.ownerGeneration.trim()
      : "";
  const conversationId =
    typeof record.conversationId === "string"
      ? record.conversationId.trim()
      : "";
  if (
    !accountScope ||
    accountScope.length > 512 ||
    !ownerGeneration ||
    ownerGeneration.length > 512 ||
    !conversationId ||
    conversationId.length > 512
  ) {
    return undefined;
  }
  return { accountScope, ownerGeneration, conversationId };
};

export const desktopChatOutboxAuthorityMatches = (
  record: DesktopChatOutboxRecord,
  authority: DesktopChatOutboxAuthority,
): boolean =>
  record.authority?.accountScope === authority.accountScope &&
  record.authority.ownerGeneration === authority.ownerGeneration &&
  record.authority.conversationId === authority.conversationId;

/**
 * Every paired computer's chat shares one scope, so a send to another computer's chat isn't stale
 * here: it waits for that computer. Only forgetting the computer removes it.
 */
const otherComputersChat = (
  conversationId: string,
  authority: DesktopChatOutboxAuthority,
): boolean => {
  if (authority.accountScope !== REMOTE_ACCOUNT_SCOPE) return false;
  const record = parseRemoteConversationId(conversationId);
  const current = parseRemoteConversationId(authority.conversationId);
  return !record || !current || record.tag !== current.tag;
};

/** Sends to a forgotten computer's chats. */
export const isDesktopChatOutboxForComputer = (
  record: DesktopChatOutboxRecord,
  tag: string,
): boolean =>
  record.authority?.accountScope === REMOTE_ACCOUNT_SCOPE &&
  parseRemoteConversationId(record.authority.conversationId)?.tag === tag;

export const partitionDesktopChatOutboxForAuthority = (
  records: DesktopChatOutboxRecord[],
  authority: DesktopChatOutboxAuthority,
): {
  active: DesktopChatOutboxRecord[];
  retained: DesktopChatOutboxRecord[];
  stale: DesktopChatOutboxRecord[];
} => {
  const active: DesktopChatOutboxRecord[] = [];
  const retained: DesktopChatOutboxRecord[] = [];
  const stale: DesktopChatOutboxRecord[] = [];
  for (const record of records) {
    if (desktopChatOutboxAuthorityMatches(record, authority)) {
      active.push(record);
      retained.push(record);
    } else if (
      record.authority?.accountScope === authority.accountScope &&
      !otherComputersChat(record.authority.conversationId, authority)
    ) {
      stale.push(record);
    } else {
      retained.push(record);
    }
  }
  return { active, retained, stale };
};

const parseAttachment = (
  value: unknown,
): DesktopChatOutboxAttachment | null => {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const path = typeof record.path === "string" ? record.path.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!path || path.length > 400 || !name || name.length > 255) return null;
  const kind = record.kind === "image" ? "image" : "file";
  const previewUri =
    typeof record.previewUri === "string" ? record.previewUri.trim() : "";
  const upload = parseUpload(record.upload);
  return {
    path,
    name,
    kind,
    ...(previewUri ? { previewUri } : {}),
    ...(upload ? { upload } : {}),
  };
};

const parseExecutionTarget = (
  value: unknown,
): AutomaticExecutionTarget | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (record.mode === "automatic" || record.mode === "cloud") {
    return { mode: record.mode };
  }
  if (
    record.mode === "device" &&
    typeof record.deviceId === "string" &&
    record.deviceId.trim()
  ) {
    return { mode: "device", deviceId: record.deviceId.trim() };
  }
  return undefined;
};

const recordScopeKey = (record: {
  sendId: string;
  authority?: DesktopChatOutboxAuthority;
}): string =>
  JSON.stringify([
    record.authority?.accountScope ?? null,
    record.authority?.ownerGeneration ?? null,
    record.authority?.conversationId ?? null,
    record.sendId,
  ]);

export const parseDesktopChatOutbox = (
  value: unknown,
): DesktopChatOutboxRecord[] => {
  if (!Array.isArray(value)) return [];
  const bySendId = new Map<string, DesktopChatOutboxRecord>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const sendId =
      typeof record.sendId === "string" ? record.sendId.trim() : "";
    const userMessageId =
      typeof record.userMessageId === "string"
        ? record.userMessageId.trim()
        : "";
    const text = typeof record.text === "string" ? record.text : "";
    const displayText =
      typeof record.displayText === "string" ? record.displayText : text;
    const createdAt = finiteNumber(record.createdAt);
    const sentAfterSequence = finiteNumber(record.sentAfterSequence);
    const sequence = finiteNumber(record.sequence);
    if (!sendId || !userMessageId || createdAt === null || sequence === null) {
      continue;
    }
    const attachments = Array.isArray(record.attachments)
      ? record.attachments
          .map(parseAttachment)
          .filter((entry): entry is DesktopChatOutboxAttachment =>
            Boolean(entry),
          )
      : [];
    const pastedTexts = parsePastedTexts(record.pastedTexts);
    const authority = parseAuthority(record.authority);
    const executionTarget = parseExecutionTarget(record.executionTarget);
    const execution = executionTarget?.mode !== "device"
      ? parseCloudModelSelection(record.execution)
      : undefined;
    const parsed = {
      sendId,
      userMessageId,
      ...(record.userMessageEventId === userMessageId ? { userMessageEventId: userMessageId } : {}),
      ...(record.structuredAttachments === true ? { structuredAttachments: true as const } : {}),
      text,
      displayText,
      ...(pastedTexts.length ? { pastedTexts } : {}),
      createdAt,
      ...(sentAfterSequence !== null ? { sentAfterSequence } : {}),
      sequence,
      attachments,
      ...(executionTarget ? { executionTarget } : {}),
      ...(execution ? { execution } : {}),
      ...(authority ? { authority } : {}),
      phase: parsePhase(record),
    };
    bySendId.set(recordScopeKey(parsed), parsed);
  }
  return [...bySendId.values()].sort(
    (a, b) => a.sequence - b.sequence || a.sendId.localeCompare(b.sendId),
  );
};

const withoutPhase = ({ phase: _phase, ...rest }: DesktopChatOutboxRecord) =>
  rest;

export const appendDesktopChatOutboxRecord = (
  current: DesktopChatOutboxRecord[],
  input: Omit<DesktopChatOutboxRecord, "sequence">,
): { records: DesktopChatOutboxRecord[]; record: DesktopChatOutboxRecord } => {
  const normalized = parseDesktopChatOutbox(current);
  const inputKey = recordScopeKey(input);
  const existing = normalized.find(
    (record) => recordScopeKey(record) === inputKey,
  );
  if (existing) {
    const normalizedInput = parseDesktopChatOutbox([
      { ...input, sequence: existing.sequence },
    ])[0];
    if (
      !normalizedInput ||
      JSON.stringify(withoutPhase(existing)) !==
        JSON.stringify(withoutPhase(normalizedInput))
    ) {
      throw new Error("Conflicting durable chat outbox identity");
    }
    return {
      records: normalized.map((record) =>
        record === existing ? normalizedInput : record,
      ),
      record: normalizedInput,
    };
  }
  const sequence =
    normalized.reduce(
      (highest, record) => Math.max(highest, record.sequence),
      0,
    ) + 1;
  const { execution: inputExecution, ...rest } = input;
  const execution = input.executionTarget?.mode !== "device"
    ? parseCloudModelSelection(inputExecution)
    : undefined;
  const record = { ...rest, sequence, ...(execution ? { execution } : {}) };
  return { records: [...normalized, record], record };
};

export const acknowledgeDesktopChatOutboxRecords = (
  current: DesktopChatOutboxRecord[],
  acceptedIds: ReadonlySet<string>,
  authority?: DesktopChatOutboxAuthority,
): DesktopChatOutboxRecord[] =>
  parseDesktopChatOutbox(current).filter(
    (record) =>
      (authority && !desktopChatOutboxAuthorityMatches(record, authority)) ||
      (!acceptedIds.has(record.sendId) &&
        !acceptedIds.has(record.userMessageId)),
  );

export const setDesktopChatOutboxRecordPhase = (
  current: DesktopChatOutboxRecord[],
  sendId: string,
  phase: DesktopChatOutboxPhase,
  authority?: DesktopChatOutboxAuthority,
): DesktopChatOutboxRecord[] =>
  parseDesktopChatOutbox(current).map((record) =>
    (record.sendId === sendId || record.userMessageId === sendId) &&
    (!authority || desktopChatOutboxAuthorityMatches(record, authority))
      ? { ...record, phase }
      : record,
  );

const outboxAttachmentPreview = (record: DesktopChatOutboxRecord) => {
  const images = record.attachments.filter((entry) => entry.kind === "image");
  return {
    hasImage: images.length > 0,
    thumbnailUris: images
      .flatMap((entry) => (entry.previewUri ? [entry.previewUri] : []))
      .slice(0, 3),
    documentNames: record.attachments
      .filter((entry) => entry.kind === "file")
      .map((entry) => entry.name),
  };
};

export const restoreOutboxMessages = (
  messages: ChatMessage[],
  outbox: DesktopChatOutboxRecord[],
): ChatMessage[] => {
  const existingIds = new Set(messages.map((message) => message.id));
  const restored = [...messages];
  for (const record of parseDesktopChatOutbox(outbox)) {
    if (existingIds.has(record.userMessageId)) continue;
    existingIds.add(record.userMessageId);
    const preview = outboxAttachmentPreview(record);
    restored.push({
      id: record.userMessageId,
      role: "user",
      text: record.displayText,
      createdAt: record.createdAt,
      ...(record.sentAfterSequence !== undefined
        ? { sentAfterSequence: record.sentAfterSequence }
        : {}),
      ...(record.pastedTexts?.length
        ? { pastedTexts: record.pastedTexts.map(toPastedTextDescriptor) }
        : {}),
      ...(record.attachments.length ? {
        attachmentPaths: record.attachments.map(entry => entry.path),
        attachmentPreviews: record.attachments.map(entry => ({
          path: entry.path, name: entry.name,
          ...(entry.previewUri ? { imageUri: entry.previewUri } : {}),
          ...(entry.upload ? { uploadId: entry.upload.id } : {}),
        })),
      } : {}),
      ...(preview.hasImage ? { hasImage: true } : {}),
      ...(preview.thumbnailUris.length > 0
        ? { thumbnailUris: preview.thumbnailUris }
        : {}),
      ...(preview.documentNames.length > 0
        ? { documentNames: preview.documentNames }
        : {}),
    });
  }
  return restored;
};
