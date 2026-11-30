import { memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { ChatVariantContext, type ChatVariant } from "./chat-text";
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
import { finishMessageJump, readMessageJump, subscribeMessageJump } from "@/features/catch-up/message-jump";
import { createReplyHandoffController, ReplyHandoffContext } from "@/app/chat/reply-handoff";
import { showToast } from "@/ui/toast";
import { useT } from "@/shared/i18n";
import { Icon, Icons, withStroke } from "../kit";
import { derive, fontSize, mixOklch, radius, useTokens } from "../theme";
import { ChatTimeDivider } from "./ChatTimeDivider";
import { InlineWorkingIndicator, type InlineIndicatorPhase, type InlineWorkingIndicatorMountProps } from "./InlineWorkingIndicator";
import { ASSISTANT_RUN_GAP, AssistantMessageRow, UserMessageRow, rowViewPayloads } from "./MessageRow";
import { UserAskRecordCard } from "./UserAskRecordCard";
import { panelSurface } from "./surfaces";
import { isViewFile } from "../views/ViewTabContent";
import { viewLiveKey } from "@stella/views/paths";
import { ChatRowIndexContext, ChatRowVisibilityContext, createRowVisibilityStore } from "./row-visibility";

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
  indicator?: InlineWorkingIndicatorMountProps;
  list?: ChatListBinding;
  recycleItems?: boolean;
  alignItemsAtEnd?: boolean;
  estimatedItemSize?: number;
  className?: string;
  contentContainerStyle?: LegendContentStyle;
  takesMessageJumps?: boolean;
  onLoadOlder?: () => boolean | void | Promise<boolean>;
  /** The sidebar look (`.chat-conversation-surface--sidebar`); unset inherits ChatVariantContext. */
  variant?: ChatVariant;
};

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
const MESSAGE_GROWTH = { edge: "none", clip: false } as const;

/** The cards under the last message (usage limit, safeguard, waiting messages) ride the list as its
 *  last row: the pinned viewport follows the rows' eased heights only, so anything below them in
 *  layout would pull it straight to the final end. */
const TAIL_ROW_KEY = "chat-row:chat-timeline:tail";

export const CHAT_DRAW_DISTANCE_COLD_PX = 300;
export const CHAT_DRAW_DISTANCE_WARM_PX = 1_200;

const MESSAGE_JUMP_MAX_PAGES = 8;
const MESSAGE_JUMP_FLASH_MS = 1_800;
const MESSAGE_JUMP_VIEW_POSITION = 0.2;
const ROW_GAP = 20;
const USER_RUN_GAP = 8;
const CARD_RUN_GAP = 8;
const EXTRA_TAIL_GAP = 14;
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

function JumpFlash() {
  const tokens = useTokens();
  const fill = derive(tokens, "chat-jump-flash", (k) => mixOklch(k.c.primary, 12, "transparent"));
  return (
    <box
      absolute={{ left: -10, top: -4, right: -10, bottom: -4 }}
      radius={radius.xl}
      fill={fill}
      inert
      loop={{ kind: "sequence", period: MESSAGE_JUMP_FLASH_MS / 1000, times: 1, frames: [{ at: 0, opacity: 1 }, { at: 0.35, opacity: 1 }, { at: 1, opacity: 0 }] }}
    />
  );
}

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

function WorkingIndicatorRow({ indicator, onVacated }: { indicator: InlineWorkingIndicatorMountProps; onVacated: (vacated: boolean) => void }) {
  const [phase, setPhase] = useState<InlineIndicatorPhase>("shown");
  useEffect(() => onVacated(phase === "vacated"), [onVacated, phase]);
  const vacated = phase === "vacated";
  return (
    <box w="full" pt={vacated ? 0 : phase === "leaving" ? 0 : 4} h={vacated ? 0 : undefined} clip={vacated ? 0 : undefined} motion={phase === "leaving" ? { dur: 0.22, bounce: 0 } : undefined}>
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
  flash: boolean;
  indicator: InlineWorkingIndicatorMountProps | undefined;
  onVacated: (vacated: boolean) => void;
};

const sameItem = (a: TimelineListItem, b: TimelineListItem) => {
  if (a === b) return true;
  if (a.id !== b.id || a.type !== b.type || a.gapAfter !== b.gapAfter || a.timeHeaderMs !== b.timeHeaderMs) return false;
  if (a.type === "message" && b.type === "message") return eventRowEqual(a.row, b.row);
  if (a.type === "ask-record" && b.type === "ask-record") return a.record === b.record;
  return true;
};

/** One timeline entry. The list rebuilds its items whenever any row changes (every streamed
 *  chunk), so each entry compares its own row and renders only when that row changed. */
const TimelineRow = memo(
  function TimelineRow({ item, index, conversationId, latestMedia, liveViews, flash, indicator, onVacated }: TimelineRowProps) {
    const body = (
      <col id={`chat-row:${item.id}`} w="full" arrivesWhole={item.type === "message"}>
        {item.type === "ask-record" ? (
          <UserAskRecordCard record={item.record} />
        ) : item.type === "working-indicator" ? (
          indicator ? <WorkingIndicatorRow indicator={indicator} onVacated={onVacated} /> : null
        ) : (
          <>
            {item.timeHeaderMs === undefined ? null : <ChatTimeDivider timestampMs={item.timeHeaderMs} />}
            <box w="full">
              {item.row.kind === "user" ? (
                <UserMessageRow row={item.row} />
              ) : (
                <AssistantMessageRow row={item.row} conversationId={conversationId} latestMedia={latestMedia} liveViews={liveViews} />
              )}
              {flash ? <JumpFlash /> : null}
            </box>
          </>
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
    a.flash === b.flash &&
    a.indicator === b.indicator &&
    a.onVacated === b.onVacated &&
    sameItem(a.item, b.item),
);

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
  indicator,
  list,
  alignItemsAtEnd = false,
  estimatedItemSize = 120,
  contentContainerStyle,
  takesMessageJumps = false,
  onLoadOlder,
  variant,
}: ChatTimelineProps) {
  const t = useT();
  const tokens = useTokens();
  const { rows, pending, olderPending } = useShownRows(incomingRows, conversationId);
  const [replyHandoffController] = useState(createReplyHandoffController);
  const askRecords = useConversationUserAskRecords(conversationId);
  const [indicatorVacated, setIndicatorVacated] = useState(false);
  const [tailFilled, setTailFilled] = useState(false);
  const tailPulledUp = Boolean(indicator && indicatorVacated && extraTail);
  const listItems = useMemo<TimelineListItem[]>(() => {
    const items = buildChatTimelineItems({ rows, includeWorkingIndicator: Boolean(indicator), askRecords });
    const timeHeaders = timestampHeaders(items.flatMap((item) => (item.type === "message" ? [{ id: item.id, timestampMs: item.row.timestampMs }] : [])));
    return items.map((item, index) => {
      const next = items[index + 1];
      const timeHeaderMs = item.type === "message" ? timeHeaders.get(item.id) : undefined;
      if (!next) return { ...item, gapAfter: 0, timeHeaderMs };
      if (item.type === "working-indicator") return { ...item, gapAfter: 0 };
      const gap = gapAfterItem(item, next);
      const gapAfter = tailPulledUp && next.type === "working-indicator" ? gap - EXTRA_TAIL_GAP : gap;
      return item.type === "message" ? { ...item, gapAfter, timeHeaderMs } : { ...item, gapAfter };
    });
  }, [askRecords, indicator, rows, tailPulledUp]);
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

  const messageJump = useSyncExternalStore(subscribeMessageJump, readMessageJump);
  const [flashItemId, setFlashItemId] = useState<string | null>(null);
  const jumpPagesRef = useRef<{ requestId: number; pages: number } | null>(null);
  useEffect(() => {
    if (!takesMessageJumps || !messageJump || !conversationId) return;
    if (messageJump.conversationId !== conversationId) return;
    const ids = new Set(messageJump.messageIds);
    const index = listItems.findIndex(
      (item) => item.type === "message" && (ids.has(item.id) || (item.row.kind === "assistant" && item.row.sourceMessageId !== undefined && ids.has(item.row.sourceMessageId))),
    );
    if (index >= 0) {
      finishMessageJump(messageJump.requestId);
      jumpPagesRef.current = null;
      list?.ref.current?.scrollToKey(`chat-row:${listItems[index]!.id}`, MESSAGE_JUMP_VIEW_POSITION);
      setFlashItemId(listItems[index]!.id);
      return;
    }
    if (isLoadingOlder || pending) return;
    const progress = jumpPagesRef.current?.requestId === messageJump.requestId ? jumpPagesRef.current : { requestId: messageJump.requestId, pages: 0 };
    jumpPagesRef.current = progress;
    if (!hasOlderEvents || !onLoadOlder || progress.pages >= MESSAGE_JUMP_MAX_PAGES) {
      finishMessageJump(messageJump.requestId);
      jumpPagesRef.current = null;
      showToast({ title: t("app.chat.catchUp.notLoaded") });
      return;
    }
    progress.pages += 1;
    void onLoadOlder();
  }, [conversationId, hasOlderEvents, isLoadingOlder, list, listItems, messageJump, onLoadOlder, pending, t, takesMessageJumps]);
  useEffect(() => {
    if (!flashItemId) return;
    const timer = setTimeout(() => setFlashItemId(null), MESSAGE_JUMP_FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashItemId]);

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
  const padding = contentPadding(contentContainerStyle);
  const contextVariant = useContext(ChatVariantContext);
  const surfaceVariant = variant ?? contextVariant;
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
      scrollFade={{ top: { size: SESSION_TOP_FADE, linear: true }, ...(padding.pb > 0 ? { bottom: { size: padding.pb, stops: SESSION_END_FADE_STOPS } } : {}) }}
      onScroll={list?.onScroll}
      onLayout={() => {
        laidOutRef.current = true;
        markReady();
      }}
      {...padding}
    >
      {alignItemsAtEnd ? <box grow={1} minH={0} /> : null}
      {children}
    </FollowingScrollBox>
  );

  if (isLoadingHistory && rows.length === 0) {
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
                {t("app.chat.timeline.empty")}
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
            {(isLoadingOlder && hasOlderEvents) || olderPending ? <col {...column}><HistoryStatus /></col> : null}
            <list {...column} estimate={estimatedItemSize} growth={MESSAGE_GROWTH} onVisibleRows={onVisibleRows}>
              {listItems.map((item, index) => (
                <TimelineRow
                  key={item.id}
                  item={item}
                  index={index}
                  conversationId={conversationId}
                  latestMedia={item.type === "message" && item.row.id === latestMediaRowId}
                  liveViews={item.type === "message" ? (liveViewsByRow.get(item.row.id) ?? "") : ""}
                  flash={flashItemId === item.id}
                  indicator={item.type === "working-indicator" ? indicator : undefined}
                  onVacated={setIndicatorVacated}
                />
              ))}
              {tail ? (
                <col key={TAIL_ROW_KEY} id={TAIL_ROW_KEY} w="full" arrivesWhole>
                  {tail}
                </col>
              ) : null}
            </list>
          </>,
        )}
      </ChatRowVisibilityContext.Provider>
    </ReplyHandoffContext.Provider>
  );
  return variant ? <ChatVariantContext.Provider value={variant}>{timeline}</ChatVariantContext.Provider> : timeline;
});
