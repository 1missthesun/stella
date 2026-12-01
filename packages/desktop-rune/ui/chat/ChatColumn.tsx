import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { ConnectorConnectCard } from "@/app/chat/ConnectorConnectCard";
import { UsageLimitChatCard } from "@/features/chat/UsageLimitChatCard";
import { SafeguardChatCard } from "@/features/chat/SafeguardChatCard";
import { ComposerNotice } from "@/app/chat/ComposerNotice";
import { ComputerLinkNotice } from "./ComputerLinkNotice";
import { SavedLoginsChatCards } from "./SavedLoginsChatCards";
import { CloudBrowserInterventionCard } from "@/features/cloud/CloudBrowserInterventionCard";
import { CloudConnectorConnectCard } from "@/features/cloud/CloudConnectorConnectCard";
import { UserAskList } from "@/features/user-ask/UserAskList";
import { ConversationEvents } from "@/app/chat/ConversationEvents";
import { MessageReplyContext } from "@/app/chat/message-reply-context";
import { ConversationFocusOverlay } from "@/app/chat/ConversationFocusOverlay";
import { useConversationFocus } from "@/features/chat/services/conversation-focus-store";
import { useChatMessages } from "@/context/use-chat-messages";
import { Composer } from "@/app/chat/Composer";
import { buildInlineWorkingIndicatorProps } from "@/features/chat/working-indicator-state";
import { useReadAloud } from "@/features/voice/services/read-aloud/use-read-aloud";
import { canSubmitDraft, type ChatColumnProps, type ComposerSubmittable } from "@/features/chat/chat-column-types";
import { useOverdueStop } from "@/features/chat/hooks/use-overdue-stop";
import { useAssistantReplyPeek } from "@/features/chat/hooks/use-assistant-reply-peek";
import { useDeferredChatMessages } from "@/features/chat/hooks/use-deferred-chat-messages";
import { useChatScrollFlag, type ChatScrollFlagStore } from "@/features/chat/chat-scroll-flags";
import { useComposerMessage, type ComposerMessageStore } from "@/features/chat/hooks/use-composer-message-state";
import { useT } from "@/shared/i18n";
import { SessionPausedBanner } from "@/global/local-mode/SessionPausedBanner";
import { WaitingMessages } from "@/global/local-mode/WaitingMessages";
import { Icon, Icons, withStroke } from "../kit";
import { derive, mix, useTokens } from "../theme";
import { UnderGlassContext, type LegendContentStyle } from "./ChatTimeline";
import { CHAT_TOP_PAD, PHONE_TOPBAR_H, SHELL_TOPBAR_HEIGHT } from "../shell/metrics";
import { isChatCovered, onPhone, PHONE_VIEWER_COMPOSER_RAISE, phoneBottomBarBase, subscribeChatCovered, notePhoneComposerAbove, notePhoneComposerStack, usePhoneSafeBottom, usePhoneSafeTop, usePhoneViewerChromeHidden, usePhoneViewerCovers } from "../shell/phone";
import { useFileViewer } from "@/features/workspace-display/file-viewer-store";
import { chromeGlass, composerGroupGlass, GlassSheen } from "../shell/glass";
import { useFileDrop } from "./use-file-drop";
import { COMPOSER_GAP, COMPOSER_NARROW_W, COMPOSER_PAD_TOP, composerShellMaxW } from "./Composer";
import { reportComposerArea } from "../replace/shell/workspace-stage/viewer-geometry";
import { reportChatColumnEdges } from "../shell/chat-column-edges";
import type { Layout } from "../../host/rune-jsx/props";
import type { HostElement } from "../../host/reconciler";
import type { ChatScrollThumb, ChatScrollThumbHandle } from "./use-chat-scroll-management";
import { useStaticHomeLook } from "./static-home";
import { ComposerActivityRow } from "./ComposerActivityRow";
import { ComposerStackPeek } from "./ComposerLeadRow";
import { DockActionButtons } from "../shell/dock/BottomDock";

export type { ChatColumnProps };

const CONTENT_PAD_BOTTOM = 28;

const CHAT_COLUMN_MAX_W = 16 * 50;

const FULL_CHAT_CONTENT_STYLE: LegendContentStyle = {
  maxWidth: "min(50rem, 100%)",
  marginLeft: "auto",
  marginRight: "auto",
  paddingLeft: 24,
  paddingRight: 24,
  paddingTop: CHAT_TOP_PAD,
  paddingBottom: CONTENT_PAD_BOTTOM,
};

const reportColumn = (r: Layout) => {
  const w = Math.min(CHAT_COLUMN_MAX_W, r.w);
  const left = r.x + (r.w - w) / 2;
  reportChatColumnEdges({ left, right: left + w });
};
const COMPOSER_OVERLAP = 12;
/** How close to its end the chat counts as showing its latest message when the composer grows. */
const KEEP_END_PX = 24;
const COMPOSER_BOTTOM = 10;
const SCROLL_BUTTON_SIZE = 32;
const SCROLL_BUTTON_BOTTOM = 28;
const SCROLLBAR_W = 10;
/** The phone viewer's immersive fade (an image or video tapped), which the composer over it shares. */
const IMMERSIVE_FADE = { dur: 0.22, bounce: 0 };

/** `inputHidden` is the Rune composer's own (desktop-ui's, which the types follow, has none). */
type StoreBackedComposerProps = Omit<ComponentProps<typeof Composer>, "message" | "canSubmit"> & { messageStore: ComposerMessageStore; submittable: ComposerSubmittable; inputHidden?: boolean };

const StoreBackedComposer = memo(function StoreBackedComposer({ messageStore, submittable, ...props }: StoreBackedComposerProps) {
  const message = useComposerMessage(messageStore);
  return (
    <Composer {...props} message={message} canSubmit={canSubmitDraft(submittable, message)} />
  );
});

const AboveComposerCards = memo(function AboveComposerCards({ conversationId }: { conversationId: string | null }) {
  return (
    <col w="full">
      <ComputerLinkNotice conversationId={conversationId} />
      <SavedLoginsChatCards conversationId={conversationId} />
      <ConnectorConnectCard conversationId={conversationId} />
      <CloudConnectorConnectCard conversationId={conversationId} />
      <CloudBrowserInterventionCard conversationId={conversationId} />
      <UserAskList conversationId={conversationId} />
      <ComposerNotice conversationId={conversationId} />
    </col>
  );
});

type ComposerAreaParts = { above: Layout | null; composer: Layout | null };

function useComposerAreaReport() {
  const parts = useRef<ComposerAreaParts>({ above: null, composer: null });
  const report = useCallback(() => {
    const area = parts.current;
    const composer = area.composer;
    if (!composer || composer.w <= 0) return reportComposerArea(null);
    const narrow = composer.w < COMPOSER_NARROW_W;
    const width = narrow ? composer.w - 16 : composerShellMaxW(composer.w);
    const shellTop = composer.y + COMPOSER_PAD_TOP + COMPOSER_GAP;
    const top = area.above && area.above.h > 0 ? Math.min(area.above.y, shellTop) : shellTop;
    reportComposerArea({ top, left: composer.x + (composer.w - width) / 2, width });
  }, []);
  useEffect(() => () => reportComposerArea(null), []);
  return useMemo(() => {
    const on = (part: keyof ComposerAreaParts) => (r: Layout) => {
      if (part === "above" && onPhone()) notePhoneComposerAbove(r.h);
      parts.current[part] = r;
      report();
    };
    return { chatAbove: on("above"), chatComposer: on("composer") };
  }, [report]);
}

/** The jump button while the list is away from its end: only this renders as that flips during a scroll. */
function ScrollToBottomSlot({ flags, hidden, bottom, onPress }: { flags: ChatScrollFlagStore; hidden: boolean; bottom: number; onPress: () => void }) {
  const show = useChatScrollFlag(flags, "showScrollButton");
  return <ScrollToBottomButton shown={show && !hidden} bottom={bottom} onPress={onPress} />;
}

/**
 * The glass button that scrolls to the latest message. It rises out of the composer's glass, pinching
 * off it, and sinks back into it (one glass group, `composerGroupGlass`); under Reduce Transparency
 * it's a solid button that fades. Its holder stays mounted so the button can morph back as it goes.
 */
function ScrollToBottomButton({ shown, onPress, bottom }: { shown: boolean; onPress: () => void; bottom: number }) {
  const t = useT();
  const tokens = useTokens();
  const glass = composerGroupGlass(tokens, true);
  const chrome = chromeGlass(tokens);
  const solid = chrome.controls;
  // Over the phone's plain chat background the bare glass all but vanishes; packages/mobile rings it, lifts it and tints the chevron.
  const phone = onPhone();
  return (
    <box absolute={{ bottom: bottom + SCROLL_BUTTON_BOTTOM - COMPOSER_OVERLAP, left: 0, right: 0 }} h={SCROLL_BUTTON_SIZE} center inert={!shown}>
      {shown ? (
        <box
          role="button"
          focusable
          label={t("app.chat.column.scrollToBottom")}
          w={SCROLL_BUTTON_SIZE}
          h={SCROLL_BUTTON_SIZE}
          center
          radius={SCROLL_BUTTON_SIZE / 2}
          fx={glass}
          fill={glass ? undefined : solid.fill}
          border={glass ? (phone ? chrome.hairline : undefined) : solid.border}
          shadow={phone ? [2, 6, tokens.dark ? "#00000059" : "#0000001f"] : undefined}
          pressScale={0.95}
          hoverGroup
          focusRing={{ color: tokens.c.ring, width: 2, offset: 0 }}
          onPress={onPress}
          enter={glass ? undefined : "fade"}
          exit={glass ? undefined : "fade"}
        >
          <GlassSheen radius={SCROLL_BUTTON_SIZE / 2} />
          <box hoverColor={tokens.c.textStrong}>
            <Icon icon={withStroke(Icons.stella.ChevronDown, 2.5)} size={16} color={phone ? tokens.c.primary : tokens.c.textWeak} />
          </box>
        </box>
      ) : null}
    </box>
  );
}

/** `.chat-scrollbar`: the overlay thumb the scroll hook drives, draggable, at the layer's right edge.
 *  The thumb follows the scroll through direct updates (`ref.set`), so scrolling costs no commits;
 *  React renders only when it first appears and when hover or drag changes its look. */
function ChatScrollbar({ bind, onDrag }: { bind: (handle: ChatScrollThumbHandle | null) => void; onDrag: (dy: number, phase: "start" | "move" | "end") => void }) {
  const tokens = useTokens();
  const [shown, setShown] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const thumbEl = useRef<HostElement | null>(null);
  const thumb = useRef<ChatScrollThumb>({ top: 0, height: 0, visible: false });
  const shownRef = useRef(false);
  const wideRef = useRef(false);
  const place = useCallback(() => {
    const t = thumb.current;
    const wide = wideRef.current;
    thumbEl.current?.set({ absolute: { top: t.top, right: wide ? 1 : 2 }, h: t.height, opacity: t.visible || wide ? 1 : 0 });
  }, []);
  useEffect(() => {
    bind((next) => {
      const prev = thumb.current;
      if (prev.top === next.top && prev.height === next.height && prev.visible === next.visible) return;
      thumb.current = next;
      if (next.height > 0 && !shownRef.current) {
        shownRef.current = true;
        setShown(true);
        return;
      }
      place();
    });
    return () => bind(null);
  }, [bind, place]);
  const look = derive(tokens, "chat-scrollbar", (k) => ({ rest: mix(k.c.foreground, 28, "transparent"), active: mix(k.c.foreground, 35, "transparent") }));
  const wide = hovered || dragging;
  wideRef.current = wide;
  useLayoutEffect(place, [place, wide, shown]);
  const t = thumb.current;
  return (
    <box absolute={{ top: 0, right: 0, bottom: 0 }} w={SCROLLBAR_W} raise={15} onHover={setHovered}>
      {shown ? (
        <box
          ref={thumbEl}
          absolute={{ top: t.top, right: wide ? 1 : 2 }}
          w={wide ? 8 : 6}
          h={t.height}
          radius={999}
          fill={dragging ? look.active : look.rest}
          opacity={t.visible || wide ? 1 : 0}
          motion={{ dur: 0.2, bounce: 0 }}
          cursor={dragging ? "grabbing" : "grab"}
          onDrag={(d) => {
            if (d.phase === "start") setDragging(true);
            if (d.phase === "end") setDragging(false);
            onDrag(d.dy, d.phase);
          }}
        />
      ) : null}
    </box>
  );
}

/** UIScrollView's indicator, sized as UIKit sizes it. */
const PHONE_THUMB_W = 3;
const PHONE_THUMB_INSET = 3;
const PHONE_THUMB_MIN = 36;
/** How short a pull past an end squeezes it. */
const PHONE_THUMB_SQUEEZED = 7;

/** A phone's scroll indicator, as UIScrollView's: a thin bar between the top bar and the composer
 *  while the chat scrolls by hand, gone half a second after it rests, squeezed against the end a
 *  pull past it reaches by as much as it overshoots. Laid out from the scroll itself (`metrics`)
 *  through direct updates, like the desktop thumb; never touched. */
function PhoneScrollIndicator({ bind, bottomInset }: { bind: (handle: ChatScrollThumbHandle | null) => void; bottomInset: number }) {
  const tokens = useTokens();
  const top = usePhoneSafeTop() + PHONE_TOPBAR_H + 4;
  const fadeEl = useRef<HostElement | null>(null);
  const barEl = useRef<HostElement | null>(null);
  const thumb = useRef<ChatScrollThumb>({ top: 0, height: 0, visible: false });
  const insets = useRef({ top, bottom: bottomInset });
  insets.current = { top, bottom: bottomInset };
  const place = useCallback(() => {
    const { visible, metrics: m } = thumb.current;
    fadeEl.current?.set({ opacity: visible && m ? 1 : 0 });
    if (!m) return;
    const track = Math.max(0, m.viewport - insets.current.top - insets.current.bottom);
    let len = Math.min(track, Math.max(PHONE_THUMB_MIN, (track * m.viewport) / Math.max(1, m.maxY + m.viewport)));
    let at = (m.maxY > 0 ? Math.max(0, Math.min(1, m.y / m.maxY)) : 0) * (track - len);
    if (m.y < 0) {
      len = Math.max(PHONE_THUMB_SQUEEZED, len + m.y);
      at = 0;
    } else if (m.y > m.maxY) {
      len = Math.max(PHONE_THUMB_SQUEEZED, len - (m.y - m.maxY));
      at = track - len;
    }
    barEl.current?.set({ absolute: { top: insets.current.top + at, right: PHONE_THUMB_INSET }, h: len });
  }, []);
  useEffect(() => {
    bind((next) => {
      thumb.current = next;
      place();
    });
    return () => bind(null);
  }, [bind, place]);
  useLayoutEffect(place, [place, top, bottomInset]);
  const fill = derive(tokens, "phone-scroll-indicator", (k) => mix(k.c.foreground, 35, "transparent"));
  return (
    <box ref={fadeEl} absolute={{ top: 0, right: 0, bottom: 0 }} w={PHONE_THUMB_W + PHONE_THUMB_INSET} raise={15} inert opacity={0} motion={{ dur: 0.25, bounce: 0 }}>
      <box ref={barEl} absolute={{ top, right: PHONE_THUMB_INSET }} w={PHONE_THUMB_W} h={PHONE_THUMB_MIN} radius={999} fill={fill} />
    </box>
  );
}

export const ChatColumn = memo(function ChatColumn({ conversation, composer, scroll, composerEntering, conversationId }: ChatColumnProps) {
  useStaticHomeLook(useTokens());
  const focus = useConversationFocus(conversationId);
  // The scroll flags (`scroll.flags`) are read only where they draw something, so scrolling doesn't render this column.
  const { noteManualScroll, scrollToBottom, list, flags } = scroll;
  const bindThumb = scroll.thumbRef as unknown as (handle: ChatScrollThumbHandle | null) => void;

  const dragStartRef = useRef<number | null>(null);
  const handleThumbDrag = useCallback(
    (dy: number, phase: "start" | "move" | "end") => {
      const ref = list.ref.current;
      if (!ref) return;
      const state = ref.getState();
      if (phase === "start") dragStartRef.current = state.scroll;
      if (phase === "end") {
        dragStartRef.current = null;
        return;
      }
      if (dragStartRef.current === null) return;
      noteManualScroll();
      const range = Math.max(1, state.contentLength - state.scrollLength);
      const next = Math.max(0, Math.min(range, dragStartRef.current + (dy / Math.max(1, state.scrollLength)) * range));
      void ref.scrollToOffset({ offset: next, animated: false });
    },
    [list.ref, noteManualScroll],
  );

  // Back at the latest message, the chat lets go of what it read back past its usual window (the
  // store keeps what an open focus view still holds). Read imperatively, so scrolling doesn't render
  // this column.
  const releaseOlder = conversation.history.releaseOlder;
  useEffect(() => {
    if (!releaseOlder) return;
    return flags.subscribe(() => {
      if (flags.get().isAtBottom) releaseOlder();
    });
  }, [flags, releaseOlder]);

  const liveMessages = useChatMessages();
  // The conversation names its views (their storage syncs as `<conversationId>/<slug>`), and where a
  // view's file isn't on this device (the web, a view made in the cloud or elsewhere) it carries its source.
  useEffect(() => {
    globalThis.stella.views?.offerMessages?.(liveMessages, conversationId);
  }, [liveMessages, conversationId]);
  // A wheel's scroll keeps the rows it has until it rests. A phone's doesn't wait: its list holds
  // what it shows where it is under a finger and through a fling (earlier messages land above it),
  // as packages/mobile's does.
  const deferredMessages = useDeferredChatMessages(liveMessages, flags, conversationId);
  const messages = onPhone() ? liveMessages : deferredMessages;
  const assistantReplyPeek = useAssistantReplyPeek({ messages, flags });

  useReadAloud(messages);

  const chatReady = messages.length > 0 && !conversation.history.isInitialLoading && !scroll.isOpeningScroll;
  useEffect(() => {
    if (chatReady) (globalThis as { __stellaTrace?: { mark(name: string): void } }).__stellaTrace?.mark("chat.ready");
  }, [chatReady]);

  const overdueStop = useOverdueStop({ working: Boolean(conversation.streaming.isStreaming), messageId: conversation.streaming.pendingUserMessageId, stop: composer.onStop });
  const indicatorProps = useMemo(
    () =>
      buildInlineWorkingIndicatorProps({
        isStreaming: Boolean(conversation.streaming.isStreaming),
        isToolActive: Boolean(conversation.streaming.isToolActive),
        answerLanded: Boolean(conversation.streaming.answerLanded),
        activeToolName: conversation.streaming.activeToolName,
        activeToolCallId: conversation.streaming.activeToolCallId,
        runtimeStatusText: conversation.streaming.runtimeStatusText,
        heldStatusText: conversation.streaming.heldStatusText,
        isCompacting: Boolean(conversation.streaming.isCompacting),
        onStop: overdueStop,
      }),
    [
      conversation.streaming.isStreaming,
      conversation.streaming.isToolActive,
      conversation.streaming.answerLanded,
      conversation.streaming.activeToolName,
      conversation.streaming.activeToolCallId,
      conversation.streaming.runtimeStatusText,
      conversation.streaming.heldStatusText,
      conversation.streaming.isCompacting,
      overdueStop,
    ],
  );
  const composerArea = useComposerAreaReport();
  const [composerStackH, setComposerStackH] = useState(onPhone() ? 0 : 64);
  // The desktop's composer stack floats this far over the window's bottom edge; the phone's sits on its bar.
  const composerBottom = onPhone() ? 0 : COMPOSER_BOTTOM;
  // The composer growing (more lines, the dictation bar, a card above it) while the chat shows its
  // latest message keeps that message above it, as the keyboard rising does: packages/mobile's
  // list pads by the footer's height and stays on its end.
  const stackHRef = useRef(0);
  const keepEndRef = useRef(false);
  const onComposerStackLayout = useCallback(
    (r: Layout) => {
      if (onPhone()) notePhoneComposerStack(r);
      const before = stackHRef.current;
      if (Math.abs(before - r.h) < 0.5) return;
      stackHRef.current = r.h;
      const state = list.ref.current?.getState();
      if (before > 0 && r.h > before && state && state.contentLength - state.scrollLength - state.scroll <= KEEP_END_PX) keepEndRef.current = true;
      setComposerStackH(r.h);
    },
    [list.ref],
  );
  useEffect(() => {
    if (!keepEndRef.current) return;
    keepEndRef.current = false;
    scrollToBottom("instant");
  }, [composerStackH, scrollToBottom]);
  // packages/mobile's chat list sits 12 pt from the screen's sides (CHAT_HORIZONTAL_INSET).
  const contentStyle = useMemo<LegendContentStyle>(() => ({ ...FULL_CHAT_CONTENT_STYLE, ...(onPhone() ? { paddingLeft: 12, paddingRight: 12 } : {}), paddingBottom: CONTENT_PAD_BOTTOM + composerStackH + composerBottom - COMPOSER_OVERLAP }), [composerStackH, composerBottom]);
  const { isDragOver, dropHandlers } = useFileDrop({ setChatContext: composer.setChatContext, conversationId });

  const replyComposerRef = useRef(composer);
  replyComposerRef.current = composer;
  const handleReplyToMessage = useCallback((text: string) => {
    const quoted = text.trim();
    if (!quoted) return;
    const current = replyComposerRef.current;
    current.setSelectedText(quoted);
    current.requestFocus?.();
  }, []);

  // The phone has one composer, this one: over a file or view (PhoneFullscreenViewer) it paints
  // above the viewer, so a draft, its attachments and a dictation in progress are the same there.
  // The viewer is a window layer (`fixed`), and only another one stacks over it, so the composer
  // goes up to the window's top layers too, pinned where it rests over the tab bar and lifted by
  // the keyboard as the viewer's own row is.
  const overViewer = onPhone() && Boolean(useFileViewer().fileId);
  const barBase = phoneBottomBarBase(usePhoneSafeBottom());
  const viewerImmersive = usePhoneViewerChromeHidden() && overViewer;
  // Over a viewer opened from another tab only the composer is drawn, not this chat's messages.
  // Nor are they once a viewer opened from the chat has landed and covers them: drawn under it,
  // they cost every frame of a scroll inside the viewer what they cost on their own.
  const tabCovers = useSyncExternalStore(subscribeChatCovered, isChatCovered, isChatCovered);
  const timelineAway = (usePhoneViewerCovers() || tabCovers) && overViewer;
  const renderComposer = (replyPeek: ComponentProps<typeof Composer>["replyPeek"]) => {
    return (
      <StoreBackedComposer
        inputHidden={viewerImmersive}
        messageStore={composer.messageStore}
        setMessage={composer.setMessage}
        chatContext={composer.chatContext}
        setChatContext={composer.setChatContext}
        selectedText={composer.selectedText}
        setSelectedText={composer.setSelectedText}
        isStreaming={conversation.streaming.isStreaming}
        submittable={composer.submittable}
        focusRequestId={composer.focusRequestId}
        conversationId={conversationId}
        onSend={composer.onSend}
        onStop={composer.onStop}
        isDragOver={isDragOver}
        replyPeek={replyPeek}
      />
    );
  };

  const { visible: replyPeekVisible, previewText: replyPeekText, dismiss: dismissReplyPeek } = assistantReplyPeek;
  const chatReplyPeek = useMemo(
    () => (replyPeekVisible ? { text: replyPeekText, onJumpToBottom: () => scrollToBottom("smooth"), onDismiss: dismissReplyPeek } : null),
    [dismissReplyPeek, replyPeekText, replyPeekVisible, scrollToBottom],
  );

  const extraTail = conversation.extraTail;
  const replying = Boolean(conversation.streaming.isStreaming);
  const chatTail = useMemo(
    () => (
      <>
        {extraTail}
        <UsageLimitChatCard conversationId={conversationId} />
        <SafeguardChatCard conversationId={conversationId} replying={replying} />
        <WaitingMessages />
      </>
    ),
    [conversationId, extraTail, replying],
  );

  return (
    <row w="full" h="full" grow={1} minW={0} minH={0} align="stretch">
      <row grow={1} minW={0} minH={0} align="stretch">
        <col grow={1} minW={0} minH={0} {...dropHandlers}>
          <col absolute={{ left: 0, top: SHELL_TOPBAR_HEIGHT, right: 0 }} raise={2}>
            <SessionPausedBanner />
          </col>
          <box grow={1} minH={0} w="full" clip={0} hidden={timelineAway} onLayout={reportColumn}>
            <box w="full" h="full" hidden={scroll.isOpeningScroll} inert={Boolean(focus)}>
              <MessageReplyContext.Provider value={handleReplyToMessage}>
                <UnderGlassContext.Provider value>
                  <ConversationEvents
                    messages={messages}
                    conversationId={conversationId}
                    pendingUserMessageId={conversation.streaming.pendingUserMessageId}
                    indicator={onPhone() ? indicatorProps : undefined}
                    hasOlderMessages={conversation.history.hasOlderMessages}
                    isLoadingOlder={conversation.history.isLoadingOlder}
                    isLoadingHistory={conversation.history.isInitialLoading}
                    historyNotice={conversation.history.notice}
                    list={list}
                    className="session-content"
                    contentContainerStyle={contentStyle}
                    estimatedItemSize={140}
                    extraTail={chatTail}
                  />
                </UnderGlassContext.Provider>
              </MessageReplyContext.Provider>
              <ScrollToBottomSlot flags={flags} hidden={assistantReplyPeek.visible} bottom={composerStackH + composerBottom} onPress={() => scrollToBottom("smooth")} />
            </box>
            <ConversationFocusOverlay conversationId={conversationId} />
          </box>
          <col
            absolute={{ left: 0, right: 0, bottom: overViewer ? barBase : composerBottom }}
            fixed={overViewer}
            keyboard={overViewer ? { lift: barBase } : undefined}
            raise={overViewer ? PHONE_VIEWER_COMPOSER_RAISE : 2}
            opacity={viewerImmersive ? 0 : 1}
            motion={overViewer ? IMMERSIVE_FADE : undefined}
            inert={viewerImmersive}
            onLayout={onComposerStackLayout}
          >
            <col w="full" onLayout={composerArea.chatAbove}>
              <ComposerStackPeek replyPeek={chatReplyPeek} />
              <AboveComposerCards conversationId={conversationId} />
              {onPhone() ? null : (
                <ComposerActivityRow
                  indicator={indicatorProps}
                  surface="glass"
                  align="start"
                  trailing={<DockActionButtons popoverAlign="end" />}
                />
              )}
            </col>
            <col w="full" onLayout={composerArea.chatComposer} enter={composerEntering ? { opacity: 0, y: 12, dur: 0.6, bounce: 0 } : undefined}>
              {renderComposer(null)}
            </col>
          </col>
        </col>
        {onPhone() ? <PhoneScrollIndicator bind={bindThumb} bottomInset={composerStackH} /> : <ChatScrollbar bind={bindThumb} onDrag={handleThumbDrag} />}
      </row>
    </row>
  );
});
