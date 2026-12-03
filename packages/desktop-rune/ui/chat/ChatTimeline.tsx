import { createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { onPhone } from "../shell/phone";
import { ChatVariantContext, type ChatVariant } from "./chat-text";
import { chatFit } from "./chat-at-end";
import type { ChatListBinding } from "./use-chat-scroll-management";
import { useChatScrollFlag, type ChatScrollFlagStore } from "@/features/chat/chat-scroll-flags";
import type { BoxProps } from "../rune";
import { buildChatTimelineItems, type ChatTimelineItem } from "@/features/chat/lib/chat-timeline-items";
import { eventRowEqual } from "@/features/chat/lib/row-equality";
import { timestampHeaders } from "@/features/chat/lib/message-time-labels";
import type { EventRowViewModel } from "@/features/chat/conversation-row-types";
import { shownAgentLabelIds } from "@/features/chat/lib/assistant-row-content";
import { extractFileLinkTargets } from "@stella/contracts/local-file-links";
import { replyAttachmentPlacement } from "@stella/contracts/reply-attachments";
import { useConversationUserAskRecords } from "@/features/user-ask/user-ask-store";
import { createReplyHandoffController, ReplyHandoffContext } from "@/app/chat/reply-handoff";
import { useT } from "@/shared/i18n";
import { Icon, Icons, withStroke } from "../kit";
import { fontSize, radius, useTokens } from "../theme";
import { ChatTimeDivider } from "./ChatTimeDivider";
import { InlineWorkingIndicator, type InlineIndicatorPhase, type InlineWorkingIndicatorMountProps } from "./InlineWorkingIndicator";
import { ASSISTANT_RUN_GAP, AssistantMessageRow, UserMessageRow, rowViewPayloads } from "./MessageRow";
import { UserAskRecordCard } from "./UserAskRecordCard";
import { panelSurface } from "./surfaces";
import { isViewFile } from "../views/ViewTabContent";
import { viewLiveKey } from "@stella/views/paths";
import { ChatRowIndexContext, ChatRowVisibilityContext, createRowVisibilityStore } from "./row-visibility";
import { hasPendingContextMenu } from "./context-menu";
import { minimizedTray } from "../shell/dock/minimized-tray-store";
import { CHAT_GLIDE } from "./glide";
import { storedReadThrough, storeReadThrough } from "./read-through";
import { rune } from "./engine";

type LegendSummedPadding = "padding" | "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft";

export type LegendContentStyle = Omit<
  CSSProperties,
  LegendSummedPadding | "paddingBlock" | "paddingBlockStart" | "paddingBlockEnd" | "paddingInline" | "paddingInlineStart" | "paddingInlineEnd"
> &
  Partial<Record<LegendSummedPadding, number>>;

type ChatTimelineProps = {
  rows: EventRowViewModel[];
  conversationId?: string | null;
  hasOlderEvents?: boolean;
  isLoadingOlder?: boolean;
  isLoadingHistory?: boolean;
  emptyState?: ReactNode;
  extraTail?: ReactNode;
  /** Why the history stops where it does (the conversation's start, or as far back as it can load), shown at its top. */
  historyNotice?: string | null;
  indicator?: InlineWorkingIndicatorMountProps;
  list?: ChatListBinding;
  recycleItems?: boolean;
  alignItemsAtEnd?: boolean;
  estimatedItemSize?: number;
  className?: string;
  contentContainerStyle?: LegendContentStyle;
  /** The sidebar look (`.chat-conversation-surface--sidebar`); unset inherits ChatVariantContext. */
  variant?: ChatVariant;
  /** When rows last landed settled (a reopen's catch-up, a reconnect's sync): they appear in place. */
  settledLandingAt?: number;
};

/** The timeline runs under floating glass chrome at both ends, so it shows there instead of fading out. */
export const UnderGlassContext = createContext(false);

/**
 * Room the list keeps clear at its end for chrome floating over it (the docked composer stack).
 * It rides the list as its last row instead of viewport padding, so as the composer grows or
 * shrinks the row's height glides on the growth spring and the pinned viewport follows it: the
 * messages ease up with the composer instead of jumping to the new end.
 */
export const TimelineEndClearanceContext = createContext(0);

/** The end-clearance row: only it reads the clearance, so a composer resize re-renders nothing else. */
function EndClearanceRow() {
  const clearance = Math.max(0, Math.round(useContext(TimelineEndClearanceContext)));
  return <box id={END_CLEARANCE_ROW_KEY} w="full" h={clearance} arrivesWhole inert />;
}

/** The timeline's scroll box, pinned to the end while the list follows the latest message. Following
 *  flips as the user scrolls, and only this box renders with it: its content is the timeline's last element. */
function FollowingScrollBox({ flags, ...box }: BoxProps & { id?: string; children?: ReactNode; flags: ChatScrollFlagStore | undefined }) {
  const follow = useChatScrollFlag(flags, "isFollowingLatest", true);
  return <col {...box} stickBottom={follow} />;
}

/**
 * desktop-ui lays a new or longer message out whole at once and only the pinned scroll eases after it
 * (use-chat-scroll-management's follow). Rows still ease their height so the pinned viewport glides,
 * but draw whole, unclipped and unfeathered, so a message never reads as growing open.
 */
// Rows (and the composer end-clearance row) ease on the spring the composer shell shares.
const MESSAGE_GROWTH = { ...CHAT_GLIDE, edge: "none", clip: false } as const;
/**
 * How long after a settled landing the rows keep still heights. Caught-up messages land in one
 * commit at their full height, so the pinned end moves once instead of gliding with each row.
 */
const SETTLED_LANDING_MS = 600;
/** How long a list following its end takes to ease up to what a sync brought in that the reader hasn't seen. */
const CATCH_UP_EASE_S = 0.4;

/** The cards under the last message (usage limit, safeguard, waiting messages) ride the list as its
 *  last row: the pinned viewport follows the rows' eased heights only, so anything below them in
 *  layout would pull it straight to the final end. */
const TAIL_ROW_KEY = "chat-row:chat-timeline:tail";
const END_CLEARANCE_ROW_KEY = "chat-row:chat-timeline:end-clearance";

export const CHAT_DRAW_DISTANCE_COLD_PX = 300;
export const CHAT_DRAW_DISTANCE_WARM_PX = 1_200;

/** packages/mobile `useChatScroll`: following a new reply stops with its top 56 pt under the 42 pt top bar. */
const PHONE_REPLY_TOP = 42 + 56;
/** How long the list rests at its end, with nothing still arriving, before the newest messages count as read to their end. */
const HOLD_RELEASE_MS = 900;
const ROW_GAP = 20;
const USER_RUN_GAP = 8;
const CARD_RUN_GAP = 8;
const EXTRA_TAIL_GAP = 14;
/**
 * packages/mobile ChatPane: every list row ends 10 pt above the next (MESSAGE_LIST_GAP), an
 * assistant row pads 2 pt above and below its bubble (ASSISTANT_ROW_PAD_VERTICAL), and the
 * working indicator's tail starts 2 pt down (chatTail). The phone's chat is tighter than the
 * desktop's on purpose.
 */
const PHONE_ROW_GAP = 10;
const PHONE_ASSISTANT_PAD = 2;
const phonePad = (item: ChatTimelineItem): number =>
  item.type === "working-indicator" || (item.type === "message" && item.row.kind === "assistant") ? PHONE_ASSISTANT_PAD : 0;
const CONTENT_MAX_W = 800;
const SESSION_TOP_FADE = 24;
const SESSION_END_FADE_STOPS: [number, number][] = [
  [0.4, 0.86],
  [0.72, 0.62],
  [1, 0.4],
];

const isCardRow = (row: EventRowViewModel): boolean =>
  row.kind === "assistant" &&
  row.text.trim().length === 0 &&
  Boolean(row.resourcePayload || row.viewPayloads?.length || row.sourceDiffPayloads?.length || row.inlineImagePayloads?.length || row.officePreviewRef || row.backgroundWork);

const hasReplyPreview = (row: EventRowViewModel): boolean => row.kind === "assistant" && Boolean(row.replyRefs?.some((ref) => ref.kind === "message") || shownAgentLabelIds(row).length);

const gapAfterRow = (current: EventRowViewModel, next: EventRowViewModel | undefined): number => {
  if (!next) return ROW_GAP;
  if (hasReplyPreview(next)) return ROW_GAP;
  if (isCardRow(current) && isCardRow(next)) return CARD_RUN_GAP;
  if (current.kind === "assistant" && next.kind === "assistant") return ASSISTANT_RUN_GAP;
  if (current.kind === "user" && next.kind === "user") return USER_RUN_GAP;
  return ROW_GAP;
};

/** An answered question card sits on the assistant's side, so it keeps the assistant's tight run
 *  gap to an assistant message or another card beside it; a user bubble still gets the turn gap. */
const gapAfterItem = (current: ChatTimelineItem, next: ChatTimelineItem): number => {
  const nextRow = next.type === "message" ? next.row : undefined;
  if (current.type === "message") {
    if (next.type === "ask-record") return current.row.kind === "assistant" ? ASSISTANT_RUN_GAP : ROW_GAP;
    return gapAfterRow(current.row, nextRow);
  }
  if (next.type === "ask-record") return ASSISTANT_RUN_GAP;
  return nextRow?.kind === "assistant" && !hasReplyPreview(nextRow) ? ASSISTANT_RUN_GAP : ROW_GAP;
};

type TimelineListItem = ChatTimelineItem & { gapAfter: number; timeHeaderMs?: number };

const hasMediaLinks = (text: string): boolean => text.trim().length > 0 && extractFileLinkTargets(text).some((target) => replyAttachmentPlacement(target) === "media");

const px = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

/** `contentContainerStyle`'s numeric paddings, as LegendList sums them. */
const contentPadding = (style: LegendContentStyle | undefined) => {
  const all = px(style?.padding) ?? 0;
  return {
    pt: (px(style?.paddingTop) ?? 0) + all,
    pr: (px(style?.paddingRight) ?? 0) + all,
    pb: (px(style?.paddingBottom) ?? 0) + all,
    pl: (px(style?.paddingLeft) ?? 0) + all,
  };
};

/** `min(50rem, 100%)` and friends: the chat column's cap, or none. */
const contentMaxWidth = (style: LegendContentStyle | undefined): number | undefined => {
  const value = style?.maxWidth;
  if (typeof value === "number") return value;
  if (typeof value === "string" && /50rem/.test(value)) return CONTENT_MAX_W;
  return undefined;
};

function HistoryStatus() {
  const tokens = useTokens();
  const surface = panelSurface(tokens);
  return (
    <row w="full" justify="center" pb={ROW_GAP}>
      <box role="status" py={8 + 1} px={12 + 1} radius={radius.full} gradient={surface.gradient} border={surface.border} shadows={surface.shadows}>
        <text size={fontSize.sm} lineHeight={fontSize.sm} color={tokens.c.textWeak}>
          Loading earlier messages...
        </text>
      </box>
    </row>
  );
}

function HistoryEnd({ text: notice }: { text: string }) {
  const tokens = useTokens();
  return (
    <row w="full" justify="center" px={12} pb={ROW_GAP}>
      <text role="status" size={fontSize.sm} color={tokens.c.textWeaker} textAlign="center">
        {notice}
      </text>
    </row>
  );
}

function WorkingIndicatorRow({ indicator, onVacated }: { indicator: InlineWorkingIndicatorMountProps; onVacated: (vacated: boolean) => void }) {
  const [phase, setPhase] = useState<InlineIndicatorPhase>("shown");
  useEffect(() => onVacated(phase === "vacated"), [onVacated, phase]);
  const vacated = phase === "vacated";
  return (
    <box w="full" pt={vacated || phase === "leaving" || onPhone() ? 0 : 4} h={vacated ? 0 : undefined} clip={vacated ? 0 : undefined} motion={phase === "leaving" ? { dur: 0.22, bounce: 0 } : undefined}>
      <InlineWorkingIndicator {...indicator} onPhase={setPhase} />
    </box>
  );
}

type TimelineRowProps = {
  item: TimelineListItem;
  index: number;
  conversationId: string | null | undefined;
  latestMedia: boolean;
  liveViews: string;
  indicator: InlineWorkingIndicatorMountProps | undefined;
  onVacated: (vacated: boolean) => void;
  /** The row's list key (useContinuousKeys): a sent message keeps its cell when it is re-identified. */
  rowKey: string;
  /** Where the phone's follow of a reply coming in stops (`followStop`), on this row. */
  followStop: number | undefined;
};

const sameItem = (a: TimelineListItem, b: TimelineListItem) => {
  if (a === b) return true;
  if (a.id !== b.id || a.type !== b.type || a.gapAfter !== b.gapAfter || a.timeHeaderMs !== b.timeHeaderMs) return false;
  if (a.type === "message" && b.type === "message") return eventRowEqual(a.row, b.row);
  if (a.type === "ask-record" && b.type === "ask-record") return a.record === b.record;
  return true;
};

/**
 * A message the person just sent rides the list at its full height at once, but its row's height
 * glides open from nothing on the growth spring while the pinned viewport follows, so the bubble,
 * whole and popping in from the first frame, rises out of the composer as the chat scrolls up to
 * make room for it, as iMessage's does. Painted in its place it would pass under the composer's
 * activity row (that row's text drawn over the bubble's) and under the glass, which refracts it,
 * showing it a second time. So for its rise it paints above them (`raise`): it slides up over the
 * composer and into its place, and drops back into the list's own layer once there.
 */
const SENT_ROW_RISE_MS = 1_200;

/** True from a sent row's arrival until its row has glided open (`SENT_ROW_RISE_MS`). */
function useSentRowRising(arrivedAt: number | undefined): boolean {
  const [, recheck] = useState(0);
  const until = arrivedAt === undefined ? 0 : arrivedAt + SENT_ROW_RISE_MS;
  const rising = performance.now() < until;
  useEffect(() => {
    if (!rising) return;
    const timer = setTimeout(() => recheck((n) => n + 1), Math.max(0, until - performance.now()) + 16);
    return () => clearTimeout(timer);
  }, [rising, until]);
  return rising;
}

/** One timeline entry. The list rebuilds its items whenever any row changes (every streamed
 *  chunk), so each entry compares its own row and renders only when that row changed. */
const TimelineRow = memo(
  function TimelineRow({ item, index, conversationId, latestMedia, liveViews, indicator, onVacated, rowKey, followStop }: TimelineRowProps) {
    const userRow = item.type === "message" && item.row.kind === "user";
    const rising = useSentRowRising(userRow ? item.row.arrivedAt : undefined);
    const leaving = item.type === "message" && item.row.kind === "user" && item.row.voice === "leaving";
    const body = (
      <col
        id={`chat-row:${rowKey}`}
        w="full"
        arrivesWhole={item.type === "message"}
        followStop={followStop}
        raise={rising || undefined}
        // A sent dictation with nothing to send closes its row on the growth spring as its bubble
        // fades (`voiceSends`), so the chat settles back before the row goes.
        h={leaving ? 0 : undefined}
      >
        {item.type === "ask-record" ? (
          <UserAskRecordCard record={item.record} />
        ) : item.type === "working-indicator" ? (
          indicator ? <WorkingIndicatorRow indicator={indicator} onVacated={onVacated} /> : null
        ) : (
          <box w="full">
            {item.row.kind === "user" ? (
              <UserMessageRow row={item.row} />
            ) : (
              <AssistantMessageRow row={item.row} conversationId={conversationId} latestMedia={latestMedia} liveViews={liveViews} />
            )}
          </box>
        )}
        {item.gapAfter > 0 ? <box h={item.gapAfter} /> : null}
      </col>
    );
    return liveViews ? <ChatRowIndexContext.Provider value={index}>{body}</ChatRowIndexContext.Provider> : body;
  },
  (a, b) =>
    a.conversationId === b.conversationId &&
    a.latestMedia === b.latestMedia &&
    a.liveViews === b.liveViews &&
    (!a.liveViews || a.index === b.index) &&
    a.indicator === b.indicator &&
    a.onVacated === b.onVacated &&
    a.rowKey === b.rowKey &&
    a.followStop === b.followStop &&
    sameItem(a.item, b.item),
);

/** True from a settled landing until its rows have laid out still. */
function useSettledLanding(at: number | undefined): boolean {
  const [, setEnded] = useState(0);
  const settling = at !== undefined && performance.now() - at < SETTLED_LANDING_MS;
  useEffect(() => {
    if (!settling || at === undefined) return;
    const timer = setTimeout(() => setEnded((n) => n + 1), Math.max(0, at + SETTLED_LANDING_MS - performance.now()) + 16);
    return () => clearTimeout(timer);
  }, [settling, at]);
  return settling;
}

type TimelineMessageItem = Extract<TimelineListItem, { type: "message" }>;
type UnseenState = {
  conversationId: string | null | undefined;
  /** Each message shown, by id, with its time. */
  known: Map<string, number | undefined>;
  unseen: Set<string>;
  /** The newest time the reader has seen (`read-through`). */
  readThrough: number;
  /** A reply is held where it starts (the last answer was a row id): following stops there. */
  held: boolean;
  /** The reader jumped to the latest and its page hasn't replaced the window yet (it can land a render or more after the load settles). */
  jumpPending: boolean;
};

/** Every row newer than `readThrough` is unseen, apart from this device's own sends. */
function unseenAfter(messages: readonly TimelineMessageItem[], readThrough: number): Set<string> {
  const unseen = new Set<string>();
  for (const item of messages) {
    if (item.row.timestampMs !== undefined && item.row.timestampMs > readThrough && !item.id.startsWith("dsp:")) unseen.add(item.id);
  }
  return unseen;
}

/** The newest time among the rows not held unseen. A sent message's local copy (`dsp:`) carries this device's clock, not the chat's. */
function newestShown(rows: Iterable<{ id: string; at: number | undefined }>, unseen: ReadonlySet<string>, floor = Number.NEGATIVE_INFINITY): number {
  let newest = floor;
  for (const { id, at } of rows) if (at !== undefined && !unseen.has(id) && !id.startsWith("dsp:")) newest = Math.max(newest, at);
  return newest;
}

/**
 * The first reply among the unseen messages the list ends with: where following stops. A message
 * someone sent (from another device) can be among them; the reply to it is where reading starts,
 * with the end of that message showing above it.
 */
function firstOfUnseenRun(messages: readonly TimelineMessageItem[], unseen: ReadonlySet<string>): string | null {
  let first: string | null = null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index]!;
    if (!unseen.has(item.id)) break;
    if (item.row.kind === "assistant") first = item.id;
  }
  return first;
}

type KeyState = { keys: Map<string, string>; sent: Map<string, { key: string; text: string }> };

/**
 * List keys that survive a sent message being re-identified. The bubble shows under a local id
 * the moment it is sent, then comes back from the runtime under the id it was accepted as; keyed
 * by id, its cell would be rebuilt there (the old one leaving as the new one enters, a second
 * bubble for a moment). A user row that appears in the same update another with the same text
 * leaves takes over that row's key, so the bubble lands once.
 */
function useContinuousKeys(items: readonly TimelineListItem[]): ReadonlyMap<string, string> {
  const stateRef = useRef<KeyState>({ keys: new Map(), sent: new Map() });
  return useMemo(() => {
    const previous = stateRef.current;
    const present = new Set(items.map((item) => item.id));
    const left = new Map<string, string>();
    for (const [id, row] of previous.sent) if (!present.has(id)) left.set(row.text, row.key);
    const next: KeyState = { keys: new Map(), sent: new Map() };
    for (const item of items) {
      let key = previous.keys.get(item.id);
      const sent = item.type === "message" && item.row.kind === "user" ? item.row : null;
      if (key === undefined && sent) {
        key = left.get(sent.text);
        if (key !== undefined) left.delete(sent.text);
      }
      key ??= item.id;
      next.keys.set(item.id, key);
      if (sent) next.sent.set(item.id, { key, text: sent.text });
    }
    stateRef.current = next;
    return next.keys;
  }, [items]);
}

/** `next` is `prev` with older rows added in front: a history page arrived. */
const isOlderPage = (prev: readonly EventRowViewModel[], next: readonly EventRowViewModel[]) => {
  const offset = next.length - prev.length;
  if (offset <= 0 || prev.length === 0) return false;
  for (let index = 0; index < prev.length; index += 1) if (next[offset + index]!.id !== prev[index]!.id) return false;
  return true;
};

/**
 * A conversation's first draw holds its newest rows: enough to fill the window before the rest of the page.
 * Rows are counted until they hold more text than a tall window shows, so a few long replies stop it early.
 */
const FIRST_DRAW_ROWS = 12;
const FIRST_DRAW_CHARS = 4000;
const NO_ROWS: EventRowViewModel[] = [];

const firstDrawCount = (rows: readonly EventRowViewModel[]) => {
  let chars = 0;
  let count = 0;
  while (count < rows.length && count < FIRST_DRAW_ROWS && chars < FIRST_DRAW_CHARS) {
    chars += rows[rows.length - 1 - count]!.text.length;
    count += 1;
  }
  return count;
};

/**
 * The rows to draw. Mounting a page of rows at once (markdown, tables, code for every reply) is one long task
 * that holds every keystroke and frame behind it: the first page at launch or on opening a conversation, and a
 * page of older history while scrolling up. Such pages are drawn from a deferred copy instead: React renders
 * them as a transition, in slices that yield to input and frames, and commits them whole. A conversation's
 * first draw shows its newest rows at once meanwhile; an older page keeps the rows already shown. Every other
 * change (a new message, a streamed chunk) draws at once.
 */
function useShownRows(rows: EventRowViewModel[], conversationId: string | null | undefined) {
  const deferred = useDeferredValue(rows, NO_ROWS);
  const shown = useRef<{ rows: EventRowViewModel[]; conversationId: string | null | undefined; filling: boolean }>({ rows: NO_ROWS, conversationId, filling: false });
  const previous = shown.current;
  const fresh = previous.rows.length === 0 || previous.conversationId !== conversationId;
  let next = rows;
  let filling = false;
  if (deferred !== rows) {
    const first = fresh ? firstDrawCount(rows) : rows.length;
    if (first < rows.length) {
      next = rows.slice(-first);
      filling = true;
    } else if (!fresh && isOlderPage(previous.rows, rows)) {
      next = previous.rows;
      filling = previous.filling;
    }
  }
  useEffect(() => {
    shown.current = { rows: next, conversationId, filling };
  });
  const pending = next !== rows;
  return { rows: next, pending, olderPending: pending && !filling };
}

export const ChatTimeline = memo(function ChatTimeline({
  rows: incomingRows,
  conversationId,
  hasOlderEvents,
  isLoadingOlder,
  isLoadingHistory,
  emptyState,
  extraTail,
  historyNotice,
  indicator,
  list,
  alignItemsAtEnd = false,
  estimatedItemSize = 120,
  contentContainerStyle,
  variant,
  settledLandingAt,
}: ChatTimelineProps) {
  const t = useT();
  const settling = useSettledLanding(settledLandingAt);
  const tokens = useTokens();
  const { rows, pending, olderPending } = useShownRows(incomingRows, conversationId);
  const [replyHandoffController] = useState(createReplyHandoffController);
  const askRecords = useConversationUserAskRecords(conversationId);
  const [indicatorVacated, setIndicatorVacated] = useState(false);
  const [tailFilled, setTailFilled] = useState(false);
  const tailPulledUp = Boolean(indicator && indicatorVacated && extraTail);
  const listItems = useMemo<TimelineListItem[]>(() => {
    const items = buildChatTimelineItems({
      rows,
      includeWorkingIndicator: Boolean(indicator),
      askRecords,
      // The first draw holds only the newest rows, and a page of history may be on its way.
      olderHidden: Boolean(hasOlderEvents) || pending,
    });
    const timeHeaders = timestampHeaders(items.flatMap((item) => (item.type === "message" ? [{ id: item.id, timestampMs: item.row.timestampMs }] : [])));
    const phone = onPhone();
    return items.map((item, index) => {
      const next = items[index + 1];
      const timeHeaderMs = item.type === "message" ? timeHeaders.get(item.id) : undefined;
      if (!next) return { ...item, gapAfter: 0, timeHeaderMs };
      if (item.type === "working-indicator") return { ...item, gapAfter: 0 };
      const gap = phone ? phonePad(item) + PHONE_ROW_GAP + phonePad(next) : gapAfterItem(item, next);
      const gapAfter = tailPulledUp && next.type === "working-indicator" ? Math.max(0, gap - EXTRA_TAIL_GAP) : gap;
      return item.type === "message" ? { ...item, gapAfter, timeHeaderMs } : { ...item, gapAfter };
    });
  }, [askRecords, hasOlderEvents, indicator, pending, rows, tailPulledUp]);
  const rowKeys = useContinuousKeys(listItems);
  // On a phone, following the latest stops with the top of what came in unseen under the top bar
  // (`followStop`), a little of the message before it still showing, when it is taller than the
  // screen: a long reply or report reads from its start, not from its end. Short ones fit and the
  // list follows their end as before; the person's own sends are never held. Several landing
  // together (a reply and the reports after it, a sync's catch-up) stop at the first one's top; one
  // growing after it appears (a streaming reply) stays held where it stopped. Rune keeps the last
  // marked row only, and a marked row the reader already scrolled past stops following altogether,
  // so exactly one row is marked, the first unseen one, until the list has rested at its end with
  // nothing still arriving (`exitImmediately` marks the indicator of a run that's over): read to
  // its end, it lets go, so a composer or dictation bar growing under the last lines keeps them in view.
  const replying = Boolean(indicator && !indicator.exitImmediately);
  const unseenRef = useRef<UnseenState | null>(null);
  const [seenAt, setSeenAt] = useState(0);
  // A chat opened with messages newer than what this device last showed (the app was closed while
  // they came) opens on the first of them, once the list has laid out.
  const openOnRef = useRef<string | null>(null);
  const scrollFlags = list?.flags;
  const jumpingToLatest = list?.jumpingToLatest;
  const unseenId = useMemo(() => {
    if (!onPhone()) return null;
    const messages = listItems.filter((item): item is TimelineMessageItem => item.type === "message");
    if (messages.length === 0) return null;
    const last = unseenRef.current;
    if (!last || last.conversationId !== conversationId) {
      // What a chat opens with is where the reader is, not something arriving, apart from what came
      // after what this device last showed of it.
      const stored = storedReadThrough(conversationId);
      const state: UnseenState = {
        conversationId,
        known: new Map(messages.map((item) => [item.id, item.row.timestampMs])),
        unseen: stored !== null ? unseenAfter(messages, stored) : new Set(),
        readThrough: stored ?? newestShown(messages.map((item) => ({ id: item.id, at: item.row.timestampMs })), new Set()),
        held: false,
        jumpPending: false,
      };
      if (stored === null) storeReadThrough(conversationId, state.readThrough);
      unseenRef.current = state;
      const first = firstOfUnseenRun(messages, state.unseen);
      state.held = first !== null;
      openOnRef.current = first;
      return first;
    }
    // A jump to the latest from deep in the history: the page that replaces the window is where the
    // reader asked to go, not an arrival, and lands at its end, everything in it seen. The intent is
    // kept here until that page shows, however late it commits; a jump whose page shares rows with
    // the window (it was near the latest) has nothing to replace once its load is done.
    const jumping = jumpingToLatest?.current ?? false;
    if (jumping) last.jumpPending = true;
    const disjoint = !messages.some((item) => last.known.has(item.id));
    if (jumping || (disjoint && last.jumpPending)) {
      if (disjoint) last.jumpPending = false;
      last.unseen.clear();
      last.held = false;
      last.known = new Map(messages.map((item) => [item.id, item.row.timestampMs]));
      last.readThrough = newestShown(messages.map((item) => ({ id: item.id, at: item.row.timestampMs })), last.unseen, last.readThrough);
      storeReadThrough(last.conversationId, last.readThrough);
      return null;
    }
    if (!pending) last.jumpPending = false;
    // A page that replaces the window with no jump (the app came back after its journal window
    // passed, a reconnect) is the chat reopened: it lands on the first of what is newer than what
    // was read, as opening it does.
    if (disjoint) {
      last.known = new Map(messages.map((item) => [item.id, item.row.timestampMs]));
      last.unseen = unseenAfter(messages, last.readThrough);
      const first = firstOfUnseenRun(messages, last.unseen);
      last.held = first !== null;
      openOnRef.current = first;
      return first;
    }
    // A row re-identified (a pending one replaced by its stored copy) leaves as its new id comes:
    // what an update that drops a row brings is that row again, unseen only if it was. Rows trimmed
    // off the top of the window (older than all it keeps) aren't that.
    const ids = new Set(messages.map((item) => item.id));
    let oldest = Number.POSITIVE_INFINITY;
    for (const item of messages) if (item.row.timestampMs !== undefined) oldest = Math.min(oldest, item.row.timestampMs);
    let dropped = false;
    let droppedUnseen = false;
    for (const [id, at] of last.known) {
      if (ids.has(id) || (at !== undefined && at < oldest)) continue;
      dropped = true;
      if (last.unseen.has(id)) droppedUnseen = true;
    }
    // Rows older than all already shown are a page loading above, not arrivals, even when newer
    // than what was read (the chat reopened on its newest page after a long absence).
    let shownFrom = Number.POSITIVE_INFINITY;
    for (const at of last.known.values()) if (at !== undefined) shownFrom = Math.min(shownFrom, at);
    // Only while the list follows its end (or already holds a reply where it starts): one reading
    // higher up finds what came in behind the jump button, and a send from there stays where they
    // read. A message sent elsewhere waiting unseen with no reply under it yet holds nothing.
    const following = scrollFlags?.get().isFollowingLatest ?? true;
    if ((following || last.held) && (!dropped || droppedUnseen)) {
      // A reply newer than what was last shown is unseen, as is a message sent from another device
      // that landed while the app was away or in a sync; never an earlier page loading above.
      const away = typeof document !== "undefined" && document.visibilityState !== "visible";
      for (const item of messages) {
        if (last.known.has(item.id)) continue;
        const at = item.row.timestampMs;
        if (at !== undefined && at < shownFrom) continue;
        const newer = at === undefined || at > last.readThrough;
        if (newer && (item.row.kind === "assistant" || settling || away)) last.unseen.add(item.id);
      }
    }
    for (const id of last.unseen) if (!ids.has(id)) last.unseen.delete(id);
    last.known = new Map(messages.map((item) => [item.id, item.row.timestampMs]));
    const first = firstOfUnseenRun(messages, last.unseen);
    last.held = first !== null;
    return first;
    // `seenAt` is read through `unseenRef`: the list read to its end marks everything seen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, jumpingToLatest, listItems, pending, scrollFlags, seenAt]);
  const listRef = list?.ref;
  useEffect(() => {
    if (!unseenId || replying || !scrollFlags) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // The list's own distance from its end, not the end flag, which a phone's rise holds back; and
    // only while the app shows: a hidden app draws nothing, so its list still stands where it was.
    const atEnd = () =>
      document.visibilityState === "visible" && (listRef?.current?.getState().isAtEnd ?? false) && !scrollFlags.get().isUserScrolling;
    const look = () => {
      if (atEnd()) {
        timer ??= setTimeout(() => {
          timer = null;
          if (!atEnd()) return;
          const state = unseenRef.current;
          if (state) {
            state.unseen.clear();
            state.held = false;
            state.readThrough = newestShown([...state.known].map(([id, at]) => ({ id, at })), state.unseen, state.readThrough);
            storeReadThrough(state.conversationId, state.readThrough);
          }
          setSeenAt(performance.now());
        }, HOLD_RELEASE_MS);
      } else if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    look();
    const unsubscribe = scrollFlags.subscribe(look);
    document.addEventListener("visibilitychange", look);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", look);
      if (timer !== null) clearTimeout(timer);
    };
  }, [listRef, replying, scrollFlags, unseenId]);
  // Leaving the app: what it showed is read, what is still held below isn't.
  useEffect(() => {
    if (!onPhone()) return;
    const leave = () => {
      const state = unseenRef.current;
      if (document.visibilityState === "visible" || !state) return;
      state.readThrough = newestShown([...state.known].map(([id, at]) => ({ id, at })), state.unseen, state.readThrough);
      storeReadThrough(state.conversationId, state.readThrough);
    };
    document.addEventListener("visibilitychange", leave);
    return () => document.removeEventListener("visibilitychange", leave);
  }, []);
  const heldReplyId = unseenId;
  // A sync bringing in what the reader hasn't seen (coming back to the app) lands whole below the
  // end, and a list following it eases up to the first one's top (`followStop`) on one movement,
  // as a reply rising into view does, rather than jumping there: Rune's eased follow, from the
  // landing's commit until its rows have settled.
  const easedFollowRef = useRef(false);
  if (settling && heldReplyId !== null && openOnRef.current === null && !easedFollowRef.current && list?.scrollId) {
    easedFollowRef.current = true;
    void rune().scroll.follow(list.scrollId, { ease: CATCH_UP_EASE_S });
  }
  useEffect(() => {
    if (settling || !easedFollowRef.current || !list?.scrollId) return;
    easedFollowRef.current = false;
    void rune().scroll.follow(list.scrollId, { ease: 0 });
  }, [settling, list?.scrollId]);
  const placeOpen = () => {
    const id = openOnRef.current;
    const ref = listRef?.current;
    if (!id || !ref) return;
    openOnRef.current = null;
    const item = listItems.find((entry) => entry.id === id);
    const key = rowKeys.get(id) ?? id;
    ref.scrollToKeyAt(item?.type === "message" && item.timeHeaderMs !== undefined ? `time:${key}` : key, PHONE_REPLY_TOP);
  };
  const replyHeld = list?.replyHeld;
  useEffect(() => {
    if (replyHeld) replyHeld.current = heldReplyId !== null;
  }, [heldReplyId, replyHeld]);
  // The reader took the list back (scrolled by hand, jumped): what came in is theirs to read, seen.
  const released = list?.released;
  useEffect(
    () =>
      released?.subscribe(() => {
        const state = unseenRef.current;
        if (!state) return;
        state.unseen.clear();
        state.held = false;
        state.readThrough = newestShown([...state.known].map(([id, at]) => ({ id, at })), state.unseen, state.readThrough);
        storeReadThrough(state.conversationId, state.readThrough);
        setSeenAt(performance.now());
      }),
    [released],
  );
  const latestMediaRowId = useMemo(() => {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.kind === "assistant" && hasMediaLinks(row.text)) return row.id;
    }
    return null;
  }, [rows]);
  // A view lives in one card, in the newest reply that made or changed it; older replies keep a chip.
  // A reply can make several views: it holds the live card of each it was the newest to touch.
  const liveViewsByRow = useMemo(() => {
    const byRow = new Map<string, string>();
    const seen = new Set<string>();
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.kind !== "assistant") continue;
      const live: string[] = [];
      for (const payload of rowViewPayloads(row)) {
        if (payload.kind !== "canvas-html" || payload.driveBacked || !isViewFile(payload.filePath)) continue;
        // One view, wherever its copy lives (this desktop's file, the cloud's Drive copy).
        const key = viewLiveKey(payload.filePath);
        if (seen.has(key)) continue;
        seen.add(key);
        live.push(payload.filePath);
      }
      if (live.length > 0) byRow.set(row.id, live.join("\n"));
    }
    return byRow;
  }, [rows]);
  const tailUserRowId = useMemo(() => {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.kind === "assistant") return null;
      if (row?.kind === "user") return row.id;
    }
    return null;
  }, [rows]);
  useEffect(() => {
    if (tailUserRowId) replyHandoffController.userMessageSent();
  }, [replyHandoffController, tailUserRowId]);
  // Sending from here (`dsp:`, the send's local copy) goes down to the latest with it: everything
  // shown before it has been seen.
  useEffect(() => {
    const state = unseenRef.current;
    if (!tailUserRowId?.startsWith("dsp:") || !onPhone() || !state) return;
    state.unseen.clear();
    state.held = false;
    state.readThrough = newestShown([...state.known].map(([id, at]) => ({ id, at })), state.unseen, state.readThrough);
    storeReadThrough(state.conversationId, state.readThrough);
  }, [tailUserRowId]);

  const laidOutRef = useRef(false);
  const reportedRef = useRef<{ dataKey: string | undefined; onReady: (() => void) | undefined } | null>(null);
  const onReady = list?.onReady;
  const dataKey = list?.dataKey;
  const markReady = useCallback(() => {
    const reported = reportedRef.current;
    if (!laidOutRef.current || (reported && reported.dataKey === dataKey && reported.onReady === onReady)) return;
    reportedRef.current = { dataKey, onReady };
    onReady?.();
  }, [dataKey, onReady]);
  useEffect(markReady, [markReady]);
  // A chat switched to in the same list has laid out already: it lands on its unseen messages now.
  useEffect(() => {
    if (laidOutRef.current) placeOpen();
  });
  const padding = contentPadding(contentContainerStyle);
  const underGlass = useContext(UnderGlassContext);
  const contextVariant = useContext(ChatVariantContext);
  const surfaceVariant = variant ?? contextVariant;
  const mainChat = surfaceVariant !== "sidebar";
  const maxW = contentMaxWidth(contentContainerStyle);
  const scrollId = list?.scrollId;

  const rowVisibility = useMemo(() => createRowVisibilityStore(), []);
  const onVisibleRows = useCallback(
    (r: { first: number; last: number; end: number }) => {
      if (r.end > r.first) rowVisibility.update(r.first, r.last);
    },
    [rowVisibility],
  );

  const tail = extraTail ? (
    <col w="full" gap={6} mt={!tailPulledUp && tailFilled ? EXTRA_TAIL_GAP : 0} onSize={(r) => setTailFilled(r.h > 0)}>
      {extraTail}
    </col>
  ) : null;
  // The padded, centred column the rows sit in. Its width cap holds its padding, as the DOM's
  // border-box `max-width` does, so the rows keep their width once the padding moves to the viewport.
  const column = { w: "full", maxW: maxW === undefined ? undefined : Math.max(0, maxW - padding.pl - padding.pr), selfAlign: "center" } as const;

  const onEmptyCanvasContextMenu = useCallback(() => {
    if (surfaceVariant === "sidebar") return;
    setTimeout(() => {
      if (hasPendingContextMenu()) return;
      minimizedTray.toggleLast();
    }, 0);
  }, [surfaceVariant]);

  const fallback = (children: ReactNode, status?: { role: "status"; label: string }) => (
    <col
      id={scrollId}
      w="full"
      h="full"
      gap={surfaceVariant === "sidebar" ? 8 : 20}
      pt={32}
      justify="center"
      align="center"
      {...status}
      onSize={mainChat ? (r) => { chatFit.view = r.h; chatFit.content = 0; } : undefined}
      onContextMenu={onEmptyCanvasContextMenu}
      onLayout={() => {
        laidOutRef.current = true;
        markReady();
      }}
    >
      {children}
    </col>
  );

  const viewport = (children: ReactNode) => (
    <FollowingScrollBox
      flags={list?.flags}
      id={scrollId}
      w="full"
      h="full"
      scrollY
      selectionGroup
      scrollFade={underGlass ? undefined : { top: { size: SESSION_TOP_FADE, linear: true }, ...(padding.pb > 0 ? { bottom: { size: padding.pb, stops: SESSION_END_FADE_STOPS } } : {}) }}
      onScroll={list?.onScroll}
      onSize={mainChat ? (r) => { chatFit.view = r.h; } : undefined}
      onContextMenu={onEmptyCanvasContextMenu}
      onLayout={() => {
        laidOutRef.current = true;
        placeOpen();
        markReady();
      }}
      {...padding}
    >
      {alignItemsAtEnd ? <box grow={1} minH={0} /> : null}
      {children}
    </FollowingScrollBox>
  );

  if ((isLoadingHistory || (isLoadingOlder && hasOlderEvents)) && rows.length === 0) {
    return fallback(
      <Icon icon={withStroke(Icons.stella.LoaderCircle, 2)} size={18} color={tokens.c.textWeak} spin={0.8} />,
      { role: "status", label: t("app.chat.timeline.loadingConversation") },
    );
  }

  if (rows.length === 0) {
    return fallback(
      <>
        {askRecords.length > 0
          ? (
              <col w="full" align="center" gap={ASSISTANT_RUN_GAP}>
                {askRecords.map((record) => (
                  <UserAskRecordCard key={record.id} record={record} />
                ))}
              </col>
            )
          : (emptyState ?? (
              <text py={40} px={20} size={fontSize.md} color={tokens.c.textWeaker} textAlign="center">
                {historyNotice ?? t("app.chat.timeline.empty")}
              </text>
            ))}
        {tail}
      </>,
    );
  }

  const timeline = (
    <ReplyHandoffContext.Provider value={replyHandoffController}>
      <ChatRowVisibilityContext.Provider value={rowVisibility}>
        {viewport(
          <>
            {/* A phone's earlier messages land above what it shows without a word, as packages/mobile's do. */}
            {((isLoadingOlder && hasOlderEvents) || olderPending) && !onPhone() ? (
              <col {...column}>
                <HistoryStatus />
              </col>
            ) : historyNotice ? (
              <col {...column}>
                <HistoryEnd text={historyNotice} />
              </col>
            ) : null}
            <list
              {...column}
              estimate={estimatedItemSize}
              growth={settling ? false : MESSAGE_GROWTH}
              onVisibleRows={onVisibleRows}
              onSize={mainChat ? (r) => { chatFit.content = r.h + padding.pt + padding.pb; } : undefined}
            >
              {(() => {
                // `<list>` reports visible rows by its direct child index, which includes time dividers.
                let childIndex = 0;
                return listItems.flatMap((item) => {
                  const key = rowKeys.get(item.id) ?? item.id;
                  const followStop = item.id === heldReplyId ? PHONE_REPLY_TOP : undefined;
                  const timeHeaderMs = item.type === "message" ? item.timeHeaderMs : undefined;
                  const header =
                    timeHeaderMs === undefined ? null : (
                      <col key={`time:${key}`} w="full" arrivesWhole followStop={followStop}>
                        <ChatTimeDivider timestampMs={timeHeaderMs} />
                      </col>
                    );
                  if (header) childIndex += 1;
                  const rowIndex = childIndex++;
                  const row = (
                    <TimelineRow
                      key={key}
                      rowKey={key}
                      followStop={timeHeaderMs === undefined ? followStop : undefined}
                      item={item}
                      index={rowIndex}
                      conversationId={conversationId}
                      latestMedia={item.type === "message" && item.row.id === latestMediaRowId}
                      liveViews={item.type === "message" ? (liveViewsByRow.get(item.row.id) ?? "") : ""}
                      indicator={item.type === "working-indicator" ? indicator : undefined}
                      onVacated={setIndicatorVacated}
                    />
                  );
                  return header ? [header, row] : [row];
                });
              })()}
              {tail ? (
                <col key={TAIL_ROW_KEY} id={TAIL_ROW_KEY} w="full" arrivesWhole>
                  {tail}
                </col>
              ) : null}
              {underGlass ? <EndClearanceRow key={END_CLEARANCE_ROW_KEY} /> : null}
            </list>
          </>,
        )}
      </ChatRowVisibilityContext.Provider>
    </ReplyHandoffContext.Provider>
  );
  return variant ? <ChatVariantContext.Provider value={variant}>{timeline}</ChatVariantContext.Provider> : timeline;
});
