import type { EventRecord } from "@stella/contracts/local-chat";
import { eventContributesFiles } from "@/features/workspace-display/agent-files";
import {
  messageText,
  type JournalRecord,
} from "@stella/contracts/conversation-protocol";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const timestampOf = (
  payload: Record<string, unknown>,
  fallback: number,
): number =>
  typeof payload.timestamp === "number" && Number.isFinite(payload.timestamp)
    ? payload.timestamp
    : fallback;

type JournalMessage = Extract<JournalRecord, { kind: "message" }>;

const wakePromptThreadIds = new WeakMap<JournalMessage, string | null>();

const agentThreadIdFromWakePrompt = (record: JournalMessage): string | null => {
  if (record.role !== "user" || record.payload.source !== "agent-thread") {
    return null;
  }
  let threadId = wakePromptThreadIds.get(record);
  if (threadId === undefined) {
    threadId = /\(thread ([^)]+)\)/u.exec(messageText(record.payload))?.[1] ?? null;
    wakePromptThreadIds.set(record, threadId);
  }
  return threadId;
};

const copyStructuredActivityFields = (
  payload: Record<string, unknown>,
): Record<string, unknown> => {
  const result: Record<string, unknown> = {};
  for (const key of [
    "agentId",
    "agentType",
    "slug",
    "title",
    "createdAt",
  ] as const) {
    if (payload[key] !== undefined) result[key] = payload[key];
  }
  return result;
};

const withoutSandboxFileFields = (
  details: Record<string, unknown> | null,
): Record<string, unknown> | null => {
  if (!details) return null;
  const {
    filePath: _filePath,
    fileChanges: _fileChanges,
    producedFiles: _producedFiles,
    ...safeDetails
  } = details;
  return safeDetails;
};

const toolResultEvent = (
  record: Extract<JournalRecord, { kind: "message" }>,
): EventRecord => {
  const details = asRecord(record.payload.details);
  const activityDetails = withoutSandboxFileFields(details);
  const resultText = messageText(record.payload);
  const requestId =
    typeof record.payload.toolCallId === "string" && record.payload.toolCallId
      ? record.payload.toolCallId
      : `cloud:${record.turnId}:tool-result:${record.seq}`;
  const toolName =
    typeof record.payload.toolName === "string" && record.payload.toolName
      ? record.payload.toolName
      : "tool";
  return {
    _id: `cloud:${record.turnId}:tool-result:${record.seq}`,
    timestamp: timestampOf(record.payload, record.createdAtMs),
    type: "tool_result",
    requestId,
    payload: {
      ...(activityDetails ?? {}),
      ...copyStructuredActivityFields(record.payload),
      toolName,
      result: activityDetails ?? resultText,
      resultPreview: resultText,
      ...(record.payload.isError === true
        ? { error: resultText || "Tool failed." }
        : {}),
    },
  };
};

export const journalLifecycleEvent = (
  record: JournalRecord,
): EventRecord | null =>
  record.kind === "card" && record.card.type === "agent-lifecycle"
    ? {
        _id: record.card.eventId,
        timestamp: record.createdAtMs,
        ...record.card.event,
      }
    : null;

const recordEvents = new WeakMap<JournalRecord, { agentId: string | undefined; event: EventRecord | null }>();

/** A record's activity event, the same object for as long as the record and its turn's agent stay the same. */
const activityEventOf = (
  record: JournalRecord,
  threadIds: ReadonlyMap<string, string>,
): EventRecord | null => {
  const agentId =
    record.kind === "card" && record.card.type === "files" ? threadIds.get(record.turnId) : undefined;
  const cached = recordEvents.get(record);
  if (cached && cached.agentId === agentId) return cached.event;
  const event = readActivityEvent(record, agentId);
  recordEvents.set(record, { agentId, event });
  return event;
};

const readActivityEvent = (
  record: JournalRecord,
  agentId: string | undefined,
): EventRecord | null => {
  const lifecycle = journalLifecycleEvent(record);
  if (lifecycle) return lifecycle;
  if (record.kind === "message" && record.role === "toolResult") return toolResultEvent(record);
  if (record.kind !== "card" || record.card.type !== "files") return null;
  return {
    _id: `cloud:${record.turnId}:files:${record.seq}`,
    timestamp: record.createdAtMs,
    type: "cloud_files",
    payload: {
      cloudDriveFiles: record.card.files,
      ...(agentId ? { agentId } : {}),
    },
  };
};

type ActivityProjectionState = {
  prevInput: readonly JournalRecord[];
  len: number;
  first: JournalRecord | undefined;
  last: JournalRecord | undefined;
  threadIds: Map<string, string>;
  filesCardTurns: Set<string>;
  activities: EventRecord[];
  files: EventRecord[];
};

const ACTIVITY_LRU_LIMIT = 8;
const activityExactCache = new WeakMap<
  readonly JournalRecord[],
  {
    len: number;
    first: JournalRecord | undefined;
    last: JournalRecord | undefined;
    activities: EventRecord[];
    files: EventRecord[];
  }
>();
const activityLru: ActivityProjectionState[] = [];

const sharesActivityPrefix = (
  records: readonly JournalRecord[],
  state: ActivityProjectionState,
): boolean => {
  if (state.len === 0 || records.length <= state.len) return false;
  if (records[0] !== state.first || records[state.len - 1] !== state.last) {
    return false;
  }
  for (let i = 1; i < state.len - 1; i += 1) {
    if (records[i] !== state.prevInput[i]) return false;
  }
  return true;
};

const projectActivityAndFiles = (
  records: readonly JournalRecord[],
): { activities: EventRecord[]; files: EventRecord[] } => {
  const len = records.length;
  const first = records[0];
  const last = len > 0 ? records[len - 1] : undefined;
  const exact = activityExactCache.get(records);
  if (exact && exact.len === len && exact.first === first && exact.last === last) {
    return exact;
  }

  for (let idx = activityLru.length - 1; idx >= 0; idx -= 1) {
    const state = activityLru[idx]!;
    if (!sharesActivityPrefix(records, state)) continue;

    // Check if any newly appended record changes threadIds for a turn that already emitted a files card.
    let invalidatesPriorFilesCard = false;
    for (let i = state.len; i < len; i += 1) {
      const record = records[i]!;
      let nextThreadId: string | null = null;
      if (
        record.kind === "card" &&
        record.card.type === "agent-lifecycle" &&
        record.card.event.type === "agent-started" &&
        !state.threadIds.has(record.turnId)
      ) {
        nextThreadId = record.card.event.payload.agentId;
      } else if (record.kind === "message") {
        nextThreadId = agentThreadIdFromWakePrompt(record);
      }
      if (
        nextThreadId !== null &&
        state.filesCardTurns.has(record.turnId) &&
        state.threadIds.get(record.turnId) !== nextThreadId
      ) {
        invalidatesPriorFilesCard = true;
        break;
      }
    }

    if (!invalidatesPriorFilesCard) {
      // First pass on delta: update threadIds for new turns
      for (let i = state.len; i < len; i += 1) {
        const record = records[i]!;
        if (
          record.kind === "card" &&
          record.card.type === "agent-lifecycle" &&
          record.card.event.type === "agent-started" &&
          !state.threadIds.has(record.turnId)
        ) {
          state.threadIds.set(record.turnId, record.card.event.payload.agentId);
        } else if (record.kind === "message") {
          const threadId = agentThreadIdFromWakePrompt(record);
          if (threadId) state.threadIds.set(record.turnId, threadId);
        }
      }

      let nextActivities = state.activities;
      let nextFiles = state.files;
      let copiedActivities = false;
      let copiedFiles = false;
      for (let i = state.len; i < len; i += 1) {
        const record = records[i]!;
        if (record.kind === "card" && record.card.type === "files") {
          state.filesCardTurns.add(record.turnId);
        }
        const event = activityEventOf(record, state.threadIds);
        if (!event) continue;
        if (!copiedActivities) {
          nextActivities = state.activities.slice();
          copiedActivities = true;
        }
        nextActivities.push(event);
        if (event.type === "cloud_files" && eventContributesFiles(event)) {
          if (!copiedFiles) {
            nextFiles = state.files.slice();
            copiedFiles = true;
          }
          nextFiles.push(event);
        }
      }

      state.prevInput = records;
      state.len = len;
      state.last = last;
      state.activities = nextActivities;
      state.files = nextFiles;
      if (idx !== activityLru.length - 1) {
        activityLru.splice(idx, 1);
        activityLru.push(state);
      }
      const entry = {
        len,
        first,
        last,
        activities: nextActivities,
        files: nextFiles,
      };
      activityExactCache.set(records, entry);
      return entry;
    }

    // Prior files card invalidated — remove stale entry and fall through to full build
    activityLru.splice(idx, 1);
    break;
  }

  const threadIds = new Map<string, string>();
  for (let i = 0; i < len; i += 1) {
    const record = records[i]!;
    if (record.kind === "card") {
      if (
        record.card.type === "agent-lifecycle" &&
        record.card.event.type === "agent-started" &&
        !threadIds.has(record.turnId)
      ) {
        threadIds.set(record.turnId, record.card.event.payload.agentId);
      }
      continue;
    }
    if (record.kind !== "message") continue;
    const threadId = agentThreadIdFromWakePrompt(record);
    if (threadId) threadIds.set(record.turnId, threadId);
  }
  const filesCardTurns = new Set<string>();
  const activities: EventRecord[] = [];
  const files: EventRecord[] = [];
  for (let i = 0; i < len; i += 1) {
    const record = records[i]!;
    if (record.kind === "card" && record.card.type === "files") {
      filesCardTurns.add(record.turnId);
    }
    const event = activityEventOf(record, threadIds);
    if (!event) continue;
    activities.push(event);
    if (event.type === "cloud_files" && eventContributesFiles(event)) {
      files.push(event);
    }
  }
  const entry = { len, first, last, activities, files };
  activityExactCache.set(records, entry);
  if (len > 0) {
    activityLru.push({
      prevInput: records,
      len,
      first,
      last,
      threadIds,
      filesCardTurns,
      activities,
      files,
    });
    if (activityLru.length > ACTIVITY_LRU_LIMIT) activityLru.shift();
  }
  return entry;
};

export const journalRecordsToCloudActivityEvents = (
  records: readonly JournalRecord[],
): EventRecord[] => projectActivityAndFiles(records).activities;

export const journalRecordsToCloudFileEvents = (
  records: readonly JournalRecord[],
): EventRecord[] => projectActivityAndFiles(records).files;

const logicalEventKey = (event: EventRecord): string | null =>
  event.requestId ? `${event.type}\u001f${event.requestId}` : null;

export const LOCAL_CLOUD_EVENT_OVERLAY_TTL_MS = 10 * 60_000;
const LOCAL_CLOUD_EVENT_MAX_FUTURE_SKEW_MS = 60_000;

type LocalCloudEventOverlayOptions = {
  nowMs?: number;
  maxAgeMs?: number;
};

const localEventIsWithinOverlayWindow = (
  event: EventRecord,
  nowMs: number,
  maxAgeMs: number,
): boolean =>
  Number.isFinite(event.timestamp) &&
  event.timestamp <= nowMs + LOCAL_CLOUD_EVENT_MAX_FUTURE_SKEW_MS &&
  event.timestamp + maxAgeMs > nowMs;

export const nextLocalCloudEventOverlayExpiry = (
  local: readonly EventRecord[],
  nowMs: number,
  maxAgeMs = LOCAL_CLOUD_EVENT_OVERLAY_TTL_MS,
): number | null => {
  let next: number | null = null;
  for (const event of local) {
    if (!localEventIsWithinOverlayWindow(event, nowMs, maxAgeMs)) continue;
    const expiresAt = event.timestamp + maxAgeMs;
    if (next === null || expiresAt < next) next = expiresAt;
  }
  return next;
};

export const mergeCanonicalCloudEventsWithLocalOverlay = (
  canonical: readonly EventRecord[],
  local: readonly EventRecord[],
  options: LocalCloudEventOverlayOptions = {},
): EventRecord[] => {
  if (local.length === 0) return canonical as EventRecord[];
  const nowMs = options.nowMs ?? Date.now();
  const maxAgeMs = Math.max(
    0,
    options.maxAgeMs ?? LOCAL_CLOUD_EVENT_OVERLAY_TTL_MS,
  );
  const canonicalIds = new Set(canonical.map((event) => event._id));
  const canonicalKeys = new Set(
    canonical.map(logicalEventKey).filter((key): key is string => key !== null),
  );
  const merged = local
    .filter((event) => {
      if (canonicalIds.has(event._id)) return false;
      const key = logicalEventKey(event);
      if (key !== null && canonicalKeys.has(key)) return false;
      return localEventIsWithinOverlayWindow(event, nowMs, maxAgeMs);
    })
    .concat(canonical);
  return merged.sort(
    (left, right) =>
      left.timestamp - right.timestamp || left._id.localeCompare(right._id),
  );
};
