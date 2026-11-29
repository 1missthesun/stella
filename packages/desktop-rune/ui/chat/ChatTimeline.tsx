import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { onPhone } from "../shell/phone";
import { ChatVariantContext, type ChatVariant } from "./chat-text";
import { chatFit } from "./chat-at-end";
import { PHONE_FOLLOW_EASE, type ChatListBinding } from "./use-chat-scroll-management";
import { rune as engine } from "./engine";
import { buildChatTimelineItems, type ChatTimelineItem } from "@/features/chat/lib/chat-timeline-items";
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
import { AssistantMessageRow, UserMessageRow, rowViewPayloads } from "./MessageRow";
import { UserAskRecordCard } from "./UserAskRecordCard";
import { panelSurface } from "./surfaces";
import { isViewFile } from "../views/ViewTabContent";
import { viewLiveKey } from "@stella/views/paths";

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
  /** When rows last landed settled (a reopen's catch-up, a reconnect's sync): they appear in place. */
  settledLandingAt?: number;
};

/** The timeline runs under floating glass chrome at both ends, so it shows there instead of fading out. */
export const UnderGlassContext = createContext(false);

/**
 * desktop-ui lays a new or longer message out whole at once and only the pinned scroll eases after it
 * (use-chat-scroll-management's follow). Rows still ease their height so the pinned viewport glides,
 * but draw whole, unclipped and unfeathered, so a message never reads as growing open.
 */
const MESSAGE_GROWTH = { edge: "none", clip: false } as const;
/**
 * How long after a settled landing the rows keep still heights. Caught-up messages land in one
 * commit at their full height, so the pinned end moves once instead of gliding with each row.
 */
const SETTLED_LANDING_MS = 600;

export const CHAT_DRAW_DISTANCE_COLD_PX = 300;
export const CHAT_DRAW_DISTANCE_WARM_PX = 1_200;

const MESSAGE_JUMP_MAX_PAGES = 8;
const MESSAGE_JUMP_FLASH_MS = 1_800;
const MESSAGE_JUMP_VIEW_POSITION = 0.2;
/** packages/mobile `useChatScroll`: following a new reply stops with its top 56 pt under the 42 pt top bar. */
const PHONE_REPLY_TOP = 42 + 56;
const ROW_GAP = 20;
const ASSISTANT_RUN_GAP = 6;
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
    <box w="full" pt={vacated || phase === "leaving" || onPhone() ? 0 : 4} h={vacated ? 0 : undefined} clip={vacated ? 0 : undefined} motion={phase === "leaving" ? { dur: 0.22, bounce: 0 } : undefined}>
      <InlineWorkingIndicator {...indicator} onPhase={setPhase} />
    </box>
  );
}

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

export const ChatTimeline = memo(function ChatTimeline({
  rows,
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
  settledLandingAt,
}: ChatTimelineProps) {
  const t = useT();
  const settling = useSettledLanding(settledLandingAt);
  const tokens = useTokens();
  const [replyHandoffController] = useState(createReplyHandoffController);
  const askRecords = useConversationUserAskRecords(conversationId);
  const [indicatorVacated, setIndicatorVacated] = useState(false);
  const [tailFilled, setTailFilled] = useState(false);
  const tailPulledUp = Boolean(indicator && indicatorVacated && extraTail);
  const listItems = useMemo<TimelineListItem[]>(() => {
    const items = buildChatTimelineItems({ rows, includeWorkingIndicator: Boolean(indicator), askRecords });
    const timeHeaders = timestampHeaders(items.flatMap((item) => (item.type === "message" ? [{ id: item.id, timestampMs: item.row.timestampMs }] : [])));
    const phone = onPhone();
    return items.map((item, index) => {
      const next = items[index + 1];
      const timeHeaderMs = item.type === "message" ? timeHeaders.get(item.id) : undefined;
      if (!next) return { ...item, gapAfter: 0, timeHeaderMs };
      if (item.type === "working-indicator") return { ...item, gapAfter: 0 };
      const gap = phone
        ? phonePad(item) + PHONE_ROW_GAP + phonePad(next)
        : item.type === "message" ? gapAfterRow(item.row, next.type === "message" ? next.row : undefined) : ROW_GAP;
      const gapAfter = tailPulledUp && next.type === "working-indicator" ? Math.max(0, gap - EXTRA_TAIL_GAP) : gap;
      return item.type === "message" ? { ...item, gapAfter, timeHeaderMs } : { ...item, gapAfter };
    });
  }, [askRecords, indicator, rows, tailPulledUp]);
  const rowKeys = useContinuousKeys(listItems);
  // packages/mobile holds only the reply still streaming in (`activeAssistantId`): once it ends,
  // the list follows its end again, so a composer or dictation bar growing under it keeps the
  // last lines in view. (`exitImmediately` marks the indicator of a run that's over.)
  const replying = Boolean(indicator && !indicator.exitImmediately);
  // packages/mobile scrolls to a reply's rows as they lay out with UIScrollView's animated scroll
  // (`use-chat-scroll`'s `setFollowTarget`), as it does to a sent message: while a reply is coming
  // in, the phone's list rises to its growing end the same way rather than jumping to it.
  const followScrollId = list?.scrollId;
  useEffect(() => {
    if (!onPhone() || !followScrollId) return;
    void engine().scroll.follow(followScrollId, { ease: replying ? PHONE_FOLLOW_EASE : 0 });
  }, [followScrollId, replying]);
  const heldReplyId = useMemo(() => {
    if (!onPhone() || !replying) return null;
    const last = listItems.findLast((item) => item.type === "message");
    return last?.type === "message" && last.row.kind === "assistant" && last.row.arrivedAt !== undefined ? last.id : null;
  }, [listItems, replying]);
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
      list?.ref.current?.scrollToKey(`chat-row:${rowKeys.get(listItems[index]!.id) ?? listItems[index]!.id}`, MESSAGE_JUMP_VIEW_POSITION);
      setFlashItemId(listItems[index]!.id);
      return;
    }
    if (isLoadingOlder) return;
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
  }, [conversationId, hasOlderEvents, isLoadingOlder, list, listItems, messageJump, onLoadOlder, t, takesMessageJumps]);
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
  const underGlass = useContext(UnderGlassContext);
  const contextVariant = useContext(ChatVariantContext);
  const surfaceVariant = variant ?? contextVariant;
  const mainChat = surfaceVariant !== "sidebar";
  const maxW = contentMaxWidth(contentContainerStyle);
  const scrollId = list?.scrollId;

  const renderItem = (item: TimelineListItem) => {
    if (item.type === "ask-record") return <UserAskRecordCard record={item.record} />;
    if (item.type === "working-indicator") return indicator ? <WorkingIndicatorRow indicator={indicator} onVacated={setIndicatorVacated} /> : null;
    return (
      <box w="full">
        {item.row.kind === "user" ? (
          <UserMessageRow row={item.row} />
        ) : (
          <AssistantMessageRow row={item.row} conversationId={conversationId} latestMedia={item.row.id === latestMediaRowId} liveViews={liveViewsByRow.get(item.row.id) ?? ""} />
        )}
        {flashItemId === item.id ? <JumpFlash /> : null}
      </box>
    );
  };

  const tail = extraTail ? (
    <col w="full" gap={6} mt={!tailPulledUp && tailFilled ? EXTRA_TAIL_GAP : 0} onSize={(r) => setTailFilled(r.h > 0)}>
      {extraTail}
    </col>
  ) : null;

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
      onLayout={() => {
        laidOutRef.current = true;
        markReady();
      }}
    >
      {children}
    </col>
  );

  const viewport = (children: ReactNode) => (
    <col
      id={scrollId}
      w="full"
      h="full"
      scrollY
      stickBottom={list?.follow ?? true}
      selectionGroup
      scrollFade={underGlass ? undefined : { top: { size: SESSION_TOP_FADE, linear: true }, ...(padding.pb > 0 ? { bottom: { size: padding.pb, stops: SESSION_END_FADE_STOPS } } : {}) }}
      onScroll={list?.onScroll}
      onSize={mainChat ? (r) => { chatFit.view = r.h; } : undefined}
      onLayout={() => {
        laidOutRef.current = true;
        markReady();
      }}
    >
      <col w="full" maxW={maxW} selfAlign="center" {...(alignItemsAtEnd ? { minH: "full", justify: "end" } : {})} {...padding} onSize={mainChat ? (r) => { chatFit.content = r.h; } : undefined}>
        {children}
      </col>
    </col>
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
          ? askRecords.map((record) => <UserAskRecordCard key={record.id} record={record} />)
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
      {viewport(
        <>
          {/* A phone's earlier messages land above what it shows without a word, as packages/mobile's do. */}
          {isLoadingOlder && hasOlderEvents && !onPhone() ? <HistoryStatus /> : null}
          <list w="full" estimate={estimatedItemSize} growth={settling ? false : MESSAGE_GROWTH}>
            {listItems.flatMap((item) => {
              const key = rowKeys.get(item.id) ?? item.id;
              const followStop = item.id === heldReplyId ? PHONE_REPLY_TOP : undefined;
              const timeHeaderMs = item.type === "message" ? item.timeHeaderMs : undefined;
              const row = (
                <col key={key} id={`chat-row:${key}`} w="full" arrivesWhole={item.type === "message"} followStop={timeHeaderMs === undefined ? followStop : undefined}>
                  {renderItem(item)}
                  {item.gapAfter > 0 ? <box h={item.gapAfter} /> : null}
                </col>
              );
              if (timeHeaderMs === undefined) return [row];
              // A message's time is a row of its own, so the list holds the message where it is
              // when the time above it goes or comes: the oldest message loaded carries one
              // until the messages before it land.
              return [
                <col key={`time:${key}`} w="full" arrivesWhole followStop={followStop}>
                  <ChatTimeDivider timestampMs={timeHeaderMs} />
                </col>,
                row,
              ];
            })}
          </list>
          {tail}
        </>,
      )}
    </ReplyHandoffContext.Provider>
  );
  return variant ? <ChatVariantContext.Provider value={variant}>{timeline}</ChatVariantContext.Provider> : timeline;
});
