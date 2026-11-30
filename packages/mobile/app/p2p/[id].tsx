// A paired computer's own chat, straight over the device link: the same conversation client,
// outbox and turn dispatch as the account's chat, with the computer's journal as the stream.
// Sends made while it's away wait for it. A quiet banner names whose Stella this is.

import { useCallback, useEffect, useMemo, useState } from "react";
import { createChatDraftStore } from "../../src/lib/chat-draft-store";
import { StyleSheet, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "../../src/components/Text";
import { ChatPane } from "../../src/components/ChatPane";
import { AppBackdrop, TOP_BAR_BAR_HEIGHT } from "../../src/components/AppBackdrop";
import { GlassIconButton } from "../../src/components/GlassIconButton";
import { StellaActivityMenu } from "../../src/components/StellaActivityMenu";
import { ComputerMemorySheet } from "../../src/components/ComputerMemorySheet";
import { ArtifactViewer } from "../../src/components/ArtifactViewer";
import type { ChatArtifact } from "../../src/types";
import { StellaStatusHeader } from "../../src/components/StellaStatusHeader";
import { runningActivityIndicatorEntries } from "../../src/lib/activity-hub-model";
import { publishActivityHub, useActivityHubSelector, type ActivityHubData } from "../../src/lib/main-shell-store";
import type { ActivityIndicatorEntry } from "@stella/contracts/activity-indicator";
import { tapLight } from "../../src/lib/haptics";
import {
  bootDeviceLink,
  computerConversation,
  computerDriveFile,
  computerStore,
  rememberComputerChat,
  retryComputer,
  stellaP2pAvailable,
  useComputer,
} from "../../src/lib/p2p/link";
import {
  computerConversationAuthority,
  useCloudCanonicalChatThread,
} from "../../src/lib/use-cloud-canonical-chat-thread";
import { openComputerDrive } from "../../src/lib/computer-drive-scope";
import { composerModelPicker } from "../../src/lib/composer-model-picker";
import { useCloudModelSettings } from "../../src/lib/use-cloud-model-settings";
import { fonts } from "../../src/theme/fonts";
import { fadeHex } from "../../src/theme/oklch";
import { useColors, useTheme } from "../../src/theme/theme-context";
import { useT } from "../../src/i18n";

const TOP_BAR_INSET = 10;
const TOP_BAR_BUTTON = 40;

export default function ComputerChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!stellaP2pAvailable || typeof id !== "string" || !id) return <Redirect href="/p2p" />;
  return <ComputerChatView computerId={id} />;
}

function ComputerChatView({ computerId }: { computerId: string }) {
  const colors = useColors();
  const { isDark } = useTheme();
  const t = useT();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const computer = useComputer(computerId);
  const link = computer?.link.state ?? "connecting";
  const online = link === "online";
  const [chat, setChat] = useState<{ conversationId: string | null; signedIn: boolean } | null>(null);
  // The computer's running tasks take the title's place, as the account's chat shows its own.
  const working = useActivityHubSelector(hasRunningTasks);
  const [menuRunning, setMenuRunning] = useState<readonly ActivityIndicatorEntry[] | null>(null);
  const [memoryOpen, setMemoryOpen] = useState(false);

  useEffect(() => {
    void bootDeviceLink().catch(() => undefined);
  }, []);

  useEffect(() => {
    rememberComputerChat(computerId);
  }, [computerId]);

  useEffect(() => {
    let active = true;
    void computerConversation(computerId).then((found) => {
      if (!active) return;
      setChat((current) => (found.conversationId || !current?.conversationId ? found : current));
    });
    return () => {
      active = false;
    };
  }, [computerId, online]);

  const name = computer?.name ?? "";
  const cloudChats = Boolean(chat && !chat.conversationId && chat.signedIn);
  /** Above the composer: the computer's state, and that a message waits while it's away. */
  const noticeFor = (held: boolean) => {
    const notice = !computer
      ? null
      : link === "revoked" || link === "not_paired"
        ? t("devices.chat.unpaired", { name })
        : held && !online
          ? t("devices.chat.held", { name })
          : link === "offline"
            ? t("devices.chat.offline", { name })
            : link !== "online"
              ? t("devices.chat.connecting", { name })
              : cloudChats
                ? t("mobile.p2p.cloudChats", { name })
                : null;
    return notice ? (
      <View style={styles.notice} accessibilityLiveRegion="polite" testID="p2p-chat-notice">
        <View
          style={[styles.noticeDot, { backgroundColor: online ? colors.ok : fadeHex(colors.textMuted, 0.5) }]}
        />
        <Text style={styles.noticeText}>{notice}</Text>
      </View>
    ) : null;
  };

  const goBack = () => {
    tapLight();
    if (router.canGoBack()) router.back();
    else router.replace("/p2p");
  };

  const barHeight = insets.top + TOP_BAR_BAR_HEIGHT;

  return (
    <View style={styles.shell}>
      <StatusBar style={isDark ? "light" : "dark"} />
      <AppBackdrop />
      <View style={styles.pane}>
        {chat?.conversationId ? (
          <ComputerChatPane
            key={chat.conversationId}
            conversationId={chat.conversationId}
            online={online}
            enabled={link !== "revoked" && link !== "not_paired"}
            noticeFor={noticeFor}
            onAway={() => retryComputer(computerId)}
          />
        ) : (
          <ChatPane
            conversationId={null}
            messages={[]}
            streaming={false}
            emptyContent={
              chat || !online ? <Text style={styles.emptyText}>{t("mobile.chat.emptyPrompt")}</Text> : null
            }
            history={{ loading: online && !chat, hasOlder: false, pageLoading: false, onLoadOlder: () => undefined }}
            composer={{
              draftStore: emptyDraft,
              enabled: false,
              sendReady: false,
              onSubmit: () => null,
              onStop: () => undefined,
              placeholder: t("mobile.chat.composerPlaceholder"),
              intervention: noticeFor(false),
            }}
          />
        )}
      </View>
      <View pointerEvents="box-none" style={[styles.topBar, { height: barHeight }]}>
        {working ? (
          <View pointerEvents="box-none" style={styles.statusLane}>
            <StellaStatusHeader onPress={setMenuRunning} />
          </View>
        ) : (
          <View pointerEvents="none" style={styles.titleLane}>
            <Text
              accessibilityRole="header"
              style={styles.title}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
              testID="p2p-chat-title"
            >
              {name ? t("devices.computerChat", { name }) : ""}
            </Text>
          </View>
        )}
        <View style={styles.topBarSide}>
          <GlassIconButton
            icon="chevron-left"
            size={TOP_BAR_BUTTON}
            iconSize={20}
            accessibilityLabel={t("mobile.common.back")}
            onPress={goBack}
          />
        </View>
        {online && chat?.conversationId ? (
          <View style={[styles.topBarEnd, styles.topBarActions]}>
            <View style={styles.topBarSide}>
              <GlassIconButton
                icon="apps"
                size={TOP_BAR_BUTTON}
                iconSize={19}
                accessibilityLabel={t("devices.chat.appsTitle", { name })}
                onPress={() => {
                  tapLight();
                  router.push(`/p2p/apps/${encodeURIComponent(computerId)}`);
                }}
              />
            </View>
            <View style={styles.topBarSide}>
              <GlassIconButton
                icon="brain"
                size={TOP_BAR_BUTTON}
                iconSize={19}
                accessibilityLabel={t("settings.memory.title")}
                onPress={() => {
                  tapLight();
                  setMemoryOpen(true);
                }}
              />
            </View>
          </View>
        ) : null}
      </View>
      {chat?.conversationId ? (
        <ComputerMemorySheet
          conversationId={chat.conversationId}
          name={name}
          visible={memoryOpen}
          onClose={() => setMemoryOpen(false)}
        />
      ) : null}
      <StellaActivityMenu
        visible={menuRunning !== null}
        running={menuRunning ?? NO_RUNNING}
        onClose={() => setMenuRunning(null)}
      />
    </View>
  );
}

const NO_RUNNING: readonly ActivityIndicatorEntry[] = [];
const hasRunningTasks = (hub: ActivityHubData | null): boolean =>
  Boolean(hub?.tasks && runningActivityIndicatorEntries(hub.tasks).length > 0);

const emptyDraft = createChatDraftStore();

function ComputerChatPane(props: {
  conversationId: string;
  online: boolean;
  enabled: boolean;
  noticeFor: (held: boolean) => React.ReactNode;
  onAway: () => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const authority = useMemo(() => computerConversationAuthority(props.conversationId), [props.conversationId]);
  const thread = useCloudCanonicalChatThread(authority, { computerOnline: props.online });
  const { online, onAway, conversationId } = props;
  const [opened, setOpened] = useState<{ artifact: ChatArtifact; gallery: readonly ChatArtifact[] | null } | null>(null);
  const [composerReserve, setComposerReserve] = useState(0);
  const openArtifact = useCallback(
    (artifact: ChatArtifact, gallery?: readonly ChatArtifact[]) => setOpened({ artifact, gallery: gallery ?? null }),
    [],
  );
  // While this chat is open, the Drive files it links to open from the computer's own Drive.
  useEffect(
    () => openComputerDrive({ conversationId, resolve: (path) => computerDriveFile(conversationId, path) }),
    [conversationId],
  );
  // The composer's model is the computer's own: a pick here sets the model that computer runs.
  const store = useMemo(() => computerStore(conversationId), [conversationId]);
  const computer = useMemo(() => (store ? { key: conversationId, client: store } : null), [conversationId, store]);
  const modelSettings = useCloudModelSettings(online && computer !== null, computer);
  const modelPicker = useMemo(
    () => (computer ? composerModelPicker(modelSettings, true, t) : undefined),
    [computer, modelSettings, t],
  );
  const { conversationTasks, conversationArtifacts } = thread;
  // The computer's tasks and files feed the same activity pill and menu as the account's chat. No
  // conversation is named: the activity board and replies to a task live in the account.
  useEffect(() => {
    publishActivityHub({ tasks: conversationTasks, artifacts: conversationArtifacts, access: null, conversationId: null });
  }, [conversationTasks, conversationArtifacts]);
  useEffect(() => () => publishActivityHub(null), []);
  const send = thread.send;
  const onSubmit = useMemo(
    () => () => {
      const sent = send();
      if (sent && !online) onAway();
      return sent;
    },
    [send, online, onAway],
  );
  return (
    <>
      <ChatPane
        conversationId={thread.conversationId ?? null}
        messages={thread.messages}
        streaming={thread.sending}
        workingIndicator={thread.workingIndicator}
        emptyContent={<Text style={styles.emptyText}>{t("mobile.chat.emptyPrompt")}</Text>}
        history={{
          loading: !thread.storageLoaded,
          hasOlder: thread.hasOlderMessages,
          pageLoading: thread.historyPageLoading,
          notice: thread.historyNotice,
          onLoadOlder: thread.loadOlderMessages,
          readOlderPage: thread.readOlderPage,
          hold: thread.holdHistory,
        }}
        composer={{
          draftStore: thread.draftStore,
          enabled: props.enabled,
          sendReady: thread.composerGate.kind === "ready",
          onSubmit,
          onStop: thread.stop,
          placeholder: t("mobile.chat.composerPlaceholder"),
          intervention: props.noticeFor(thread.heldForComputer === true),
          modelPicker,
        }}
        attachments={{
          items: thread.attachments,
          onAdd: thread.addAttachments,
          onRemove: thread.removeAttachment,
          onRetry: thread.retryAttachment,
          max: thread.maxAttachments,
        }}
        activityTasks={thread.conversationTasks}
        catchingUp={thread.catchingUp}
        onOpenArtifact={openArtifact}
        onFooterHeightChange={setComposerReserve}
      />
      <ArtifactViewer
        visible={opened !== null}
        artifact={opened?.artifact ?? null}
        access={null}
        onClose={() => setOpened(null)}
        siblings={opened?.gallery ?? conversationArtifacts}
        onNavigate={(artifact) => setOpened((current) => ({ artifact, gallery: current?.gallery ?? null }))}
        bottomReserve={composerReserve}
      />
    </>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) =>
  StyleSheet.create({
    shell: { flex: 1, backgroundColor: colors.background },
    pane: { flex: 1, minHeight: 0, paddingHorizontal: 20 },
    topBar: {
      alignItems: "flex-end",
      flexDirection: "row",
      left: 0,
      paddingHorizontal: TOP_BAR_INSET,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 1,
    },
    topBarSide: { alignItems: "center", height: 44, justifyContent: "center", width: 44 },
    topBarEnd: { marginLeft: "auto" },
    topBarActions: { flexDirection: "row" },
    statusLane: {
      bottom: 0,
      height: 44,
      left: 0,
      position: "absolute",
      right: 0,
    },
    titleLane: {
      alignItems: "center",
      bottom: 0,
      height: 44,
      justifyContent: "center",
      // Centred, clear of the back button and the two buttons on the right.
      left: TOP_BAR_INSET + 2 * 44 + 8,
      position: "absolute",
      right: TOP_BAR_INSET + 2 * 44 + 8,
    },
    title: {
      color: colors.textMuted,
      fontFamily: fonts.sans.semiBold,
      fontSize: 16,
      letterSpacing: -0.3,
    },
    notice: {
      alignItems: "center",
      alignSelf: "stretch",
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderRadius: 15,
      borderWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 11,
    },
    noticeDot: { width: 7, height: 7, borderRadius: 4 },
    noticeText: {
      flex: 1,
      color: colors.text,
      fontFamily: fonts.sans.regular,
      fontSize: 14,
      lineHeight: 19,
    },
    emptyText: {
      color: colors.textMuted,
      fontFamily: fonts.sans.regular,
      fontSize: 16,
      textAlign: "center",
    },
  });
