// A view as a conversation carries it, for the devices that don't have its file (the web, the
// phone): the orchestrator's `view` tool call has the whole source in its arguments (and the data,
// when it gave some), and its result names the file it wrote, so the newest successful call for a
// file is the view to run. The source is read from the call: the cloud journal redacts tool results
// (any `name="value"` looks like a secret to it), which leaves a result's copy of the source broken.
import { isViewPath, viewIdentityFromPath } from "./paths";
import { parseRemoteConversationId } from "@stella/contracts/p2p";

/** Who made a version: Stella's own `view` call, a task's view card, or the user restoring an earlier one. */
export type ViewAuthor = { kind: "stella" } | { kind: "task"; agentId: string; title?: string } | { kind: "restore"; from: number };

/** The newest version of one view the conversation carries. */
export type ConversationView = {
  filePath: string;
  slug?: string;
  title?: string;
  source: string;
  /** The newest data any call gave; `undefined` when none did. */
  data?: unknown;
  /** When the call that gave `data` was written (its version's `createdAt`), to weigh it against the account's live data. */
  dataAt?: number;
  /** When the newest source was written (the tool's `createdAt`, else the event's time). */
  createdAt: number;
  /** Who wrote the newest source. */
  by?: ViewAuthor;
  /** The newest source is a broken draft (saved, but it doesn't compile, lint or render): no good version exists yet. */
  problems?: true;
};

/**
 * Whether a `view` result reports problems (it was saved but doesn't compile, lint or render):
 * a broken draft the agent fixes next, so not a version anyone would go back to or run.
 */
export function viewResultHasProblems(payload: unknown): boolean {
  const p = record(payload);
  const details = record(p?.details) ?? record(p?.result) ?? p;
  return Array.isArray(details?.problems) && details.problems.length > 0;
}

/**
 * Whether `next` is the version of a view to run instead of `previous`: a good version always
 * beats a broken draft (which the view's own computer never runs either), then the newer wins.
 */
export const supersedesConversationView = (next: Pick<ConversationView, "createdAt" | "problems">, previous: Pick<ConversationView, "createdAt" | "problems">): boolean =>
  Boolean(next.problems) === Boolean(previous.problems) ? next.createdAt >= previous.createdAt : !next.problems;

/** The author a `view` result names (a task's card and a restore carry theirs in the details). */
export const viewAuthorOf = (details: Record<string, unknown>): ViewAuthor => {
  if (typeof details.restoredFrom === "number" && Number.isFinite(details.restoredFrom)) return { kind: "restore", from: details.restoredFrom };
  if (typeof details.agentId === "string" && details.agentId) {
    return { kind: "task", agentId: details.agentId, ...(typeof details.agentTitle === "string" && details.agentTitle ? { title: details.agentTitle } : {}) };
  }
  return { kind: "stella" };
};

/**
 * Whether a view as a conversation carries it is that conversation's own: a path in a chat's
 * folder (`outputs/views/<conversation>/<slug>.view.tsx`) names its view, so a card whose path
 * names another conversation, or another slug, claims a view that isn't its and is left out.
 */
export const viewOwnedBy = (view: { filePath: string; slug?: string }, conversationId: string | null | undefined): boolean => {
  const named = viewIdentityFromPath(view.filePath);
  if (!named) return true;
  if (view.slug !== undefined && view.slug !== named.slug) return false;
  // A paired computer's chat on this device (`local_p2p-…`) names its views' folder by its id there.
  const own = parseRemoteConversationId(conversationId)?.conversationId ?? conversationId;
  return !own || named.conversationId === own;
};

/** The loose shape of a tool result event (desktop events, and the web's journal records alike). */
export type ViewToolEvent = {
  type?: string;
  /** Pairs a tool call with its result. */
  requestId?: string;
  timestamp?: number;
  payload?: unknown;
};

export const VIEW_TOOL = "view";

/** How far a version's own time may run ahead of the event that carries it. */
export const VIEW_CLOCK_SKEW_MS = 5 * 60_000;

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** A `view` tool call's arguments, or null. */
export function viewToolCallArgs(event: ViewToolEvent): Record<string, unknown> | null {
  if (event.type !== "tool_request") return null;
  const payload = record(event.payload);
  return payload && payload.toolName === VIEW_TOOL ? record(payload.args) : null;
}

/** The view one tool result event carries (its source from `call`, the call's arguments, when known), or null. */
export function viewFromToolEvent(event: ViewToolEvent, call?: Record<string, unknown> | null): (Omit<ConversationView, "data"> & { data?: unknown; hasData: boolean }) | null {
  if (event.type !== "tool_result") return null;
  const payload = record(event.payload);
  if (!payload || payload.toolName !== VIEW_TOOL || payload.error) return null;
  const details = record(payload.details) ?? record(payload.result) ?? payload;
  const filePath = typeof details.filePath === "string" ? details.filePath : "";
  const source = typeof call?.source === "string" ? call.source : typeof details.source === "string" ? details.source : "";
  const from = call && "data" in call ? call : details;
  if (!filePath || !source || !isViewPath(filePath)) return null;
  const stamped = typeof event.timestamp === "number" && Number.isFinite(event.timestamp) ? event.timestamp : null;
  const claimed = typeof details.createdAt === "number" && Number.isFinite(details.createdAt) ? details.createdAt : null;
  // A version's own time orders it, but never past the event that carries it: no clock ahead can pin a view.
  const createdAt = Math.max(0, claimed === null ? (stamped ?? 0) : stamped === null ? claimed : Math.min(claimed, stamped + VIEW_CLOCK_SKEW_MS));
  return {
    filePath,
    source,
    createdAt,
    by: viewAuthorOf(details),
    ...(typeof details.slug === "string" ? { slug: details.slug } : {}),
    ...(typeof details.title === "string" ? { title: details.title } : typeof call?.title === "string" ? { title: call.title } : {}),
    hasData: "data" in from,
    ...("data" in from ? { data: from.data } : {}),
  };
}

/** The newest version of each view among `events` (in conversation order), by file path. */
export function latestConversationViews(events: Iterable<ViewToolEvent>, into = new Map<string, ConversationView>()): Map<string, ConversationView> {
  const calls = new Map<string, Record<string, unknown>>();
  for (const event of events) {
    const args = viewToolCallArgs(event);
    if (args) {
      if (event.requestId) calls.set(event.requestId, args);
      continue;
    }
    const found = viewFromToolEvent(event, event.requestId ? calls.get(event.requestId) : null);
    if (!found) continue;
    const view = viewResultHasProblems(event.payload) ? { ...found, problems: true as const } : found;
    const previous = into.get(view.filePath);
    if (previous && !supersedesConversationView(view, previous)) {
      if (!view.problems && view.hasData && previous.data === undefined) {
        previous.data = view.data;
        previous.dataAt = view.createdAt;
      }
      continue;
    }
    const { hasData, ...rest } = view;
    into.set(view.filePath, {
      ...rest,
      ...(hasData
        ? { data: view.data, dataAt: view.createdAt }
        : previous && previous.data !== undefined
          ? { data: previous.data, ...(previous.dataAt !== undefined ? { dataAt: previous.dataAt } : {}) }
          : {}),
    });
  }
  return into;
}
