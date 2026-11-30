import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "./Text";
import type { ReplyRef } from "@stella/contracts/reply-refs";
import type { ChatMessage } from "../types";
import type { Colors } from "../theme/colors";
import { fonts } from "../theme/fonts";
import {
  mobileReplyContexts,
  mobileReplyLineage,
  type MobileReplyContexts,
} from "../lib/mobile-reply-context";
import { FileViewerFooter, FileViewerPanel } from "./FileViewerPanel";
import { replyTitle } from "./ReplyPreview";

export type AgentReplyRef = Extract<ReplyRef, { kind: "agent" }>;

const FOOTER_FALLBACK_HEIGHT = 56;
/** How long a read-back waits for the history budget before asking again. */
const OLDER_RETRY_MS = 1_000;
/** A view opening with fewer of its messages than this reads back on its own, so it isn't left blank. */
const OPENING_FILL_MESSAGES = 6;
/** The rows keep their place while older ones arrive above them (index 0 is the header). */
const KEEP_ROWS_IN_PLACE = { minIndexForVisible: 1 } as const;

/**
 * The message this view starts from is loaded, so nothing of it lies further back: the root
 * message, or for a task the message that started it together with the request it answered.
 */
function lineageStartLoaded(messages: readonly ChatMessage[], root: ReplyRef): boolean {
  const loaded = (id: string) =>
    messages.some((message) => message.id === id || message.canonicalId === id);
  if (root.kind === "message") return loaded(root.id);
  return messages.some(
    (message) =>
      message.startedThreadIds?.includes(root.threadId) &&
      (!message.requestId || loaded(message.requestId)),
  );
}

export function ReplyViewer({
  root,
  bottomReserve,
  messages,
  colors,
  onClose,
  renderMessage,
  hasOlder,
  loadingOlder,
  readOlderPage,
  holdHistory,
  historyNotice,
}: {
  root: ReplyRef;
  bottomReserve: number;
  messages: readonly ChatMessage[];
  colors: Colors;
  onClose: () => void;
  renderMessage: (
    message: ChatMessage,
    contexts: MobileReplyContexts,
  ) => ReactNode;
  hasOlder?: boolean;
  loadingOlder?: boolean;
  /** Asks for the next older page; false when none was asked for. */
  readOlderPage?: () => boolean;
  /** Keeps what this view reads back until the returned release runs. */
  holdHistory?: () => () => void;
  historyNotice?: string | null;
}) {
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const lineage = useMemo(
    () => mobileReplyLineage(messages, root),
    [messages, root],
  );
  const contexts = useMemo(() => mobileReplyContexts(lineage), [lineage]);
  const startLoaded = useMemo(
    () => lineageStartLoaded(messages, root),
    [messages, root],
  );
  const canReadBack = Boolean(hasOlder && readOlderPage) && !startLoaded;

  useEffect(() => holdHistory?.(), [holdHistory]);

  // Reading back: the lineage's size when it began, or null. A page can hold nothing of this
  // view (a task's messages are a few among many), so it goes on page after page until something
  // of it arrives or its start is reached.
  const [readingFrom, setReadingFrom] = useState<number | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const filledOnOpenRef = useRef(false);
  useEffect(() => {
    if (filledOnOpenRef.current || !canReadBack) return;
    filledOnOpenRef.current = true;
    if (lineage.length < OPENING_FILL_MESSAGES) {
      setReadingFrom(OPENING_FILL_MESSAGES - 1);
    }
  }, [canReadBack, lineage.length]);
  const reading = readingFrom !== null && canReadBack && lineage.length <= readingFrom;
  useEffect(() => {
    if (readingFrom === null) return;
    if (!reading) {
      setReadingFrom(null);
      return;
    }
    if (loadingOlder) return;
    if (readOlderPage?.()) return;
    const timer = setTimeout(() => setRetryTick((tick) => tick + 1), OLDER_RETRY_MS);
    return () => clearTimeout(timer);
  }, [readingFrom, reading, loadingOlder, readOlderPage, retryTick]);
  const readEarlier = useCallback(() => {
    if (reading) return;
    setReadingFrom(lineage.length);
  }, [lineage.length, reading]);

  const scrollRef = useRef<ScrollView>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const [footerHeight, setFooterHeight] = useState(FOOTER_FALLBACK_HEIGHT);
  const measuredRef = useRef(false);
  const onContentSizeChange = useCallback((_width: number, height: number) => {
    if (height <= 0) return;
    if (!measuredRef.current) {
      measuredRef.current = true;
      scrollRef.current?.scrollToEnd({ animated: false });
    }
    setContentHeight((current) =>
      current !== null && Math.abs(current - height) < 1 ? current : height,
    );
  }, []);
  return (
    <FileViewerPanel
      onClose={onClose}
      closeLabel="Close"
      bottomReserve={bottomReserve}
      preferredHeight={contentHeight === null ? null : contentHeight + footerHeight}
      ready={contentHeight !== null}
    >
      <View style={styles.root}>
        <ScrollView
          ref={scrollRef}
          style={styles.body}
          contentContainerStyle={styles.content}
          onContentSizeChange={onContentSizeChange}
          maintainVisibleContentPosition={KEEP_ROWS_IN_PLACE}
        >
          <View>
            {reading ? (
              <View style={styles.loadOlder}>
                <Text style={styles.loadOlderText}>Loading earlier messages…</Text>
              </View>
            ) : canReadBack ? (
              <Pressable
                accessibilityRole="button"
                onPress={readEarlier}
                style={styles.loadOlder}
              >
                <Text style={styles.loadOlderText}>Load earlier messages</Text>
              </Pressable>
            ) : !startLoaded && historyNotice ? (
              <View style={styles.loadOlder}>
                <Text style={styles.loadOlderText}>{historyNotice}</Text>
              </View>
            ) : null}
          </View>
          {lineage.map((message) => (
            <View key={message.id} style={styles.row}>
              {renderMessage(message, contexts)}
            </View>
          ))}
        </ScrollView>
        <View
          onLayout={(event) => {
            const next = Math.ceil(event.nativeEvent.layout.height);
            if (next > 0) setFooterHeight(next);
          }}
        >
          <FileViewerFooter
            name={replyTitle(root)}
            actions={[]}
            onClose={onClose}
            closeLabel="Close"
          />
        </View>
      </View>
    </FileViewerPanel>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    root: { flex: 1 },
    body: { flex: 1 },
    content: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 0 },
    row: { marginBottom: 14 },
    loadOlder: { padding: 12, alignSelf: "center" },
    loadOlderText: {
      color: colors.textMuted,
      fontFamily: fonts.sans.regular,
      fontSize: 12.5,
    },
  });
