import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useT } from "@/shared/i18n";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { useUiState } from "@/context/ui-state";
import { useComposerMessage } from "@/features/chat/hooks/use-composer-message-state";
import { onEngineEvent } from "../../../desktop-rune/host/bridge";
import { fileViewer, useFileViewer } from "@/features/workspace-display/file-viewer-store";
import { useDisplayTabList } from "@/features/workspace-display/tab-store";
import { look, useTokens } from "../../../desktop-rune/ui/theme";
import { Composer } from "../../../desktop-rune/ui/chat/Composer";
import { AdaptiveGlass, GlassSheen, useGlassBackdrop } from "../../../desktop-rune/ui/shell/glass";
import { phoneBottomBarBase, ViewerInsetsContext } from "../../../desktop-rune/ui/shell/phone";
import { ViewTabContent, isViewFile } from "../../../desktop-rune/ui/views/ViewTabContent";
import type { PhoneInsets } from "./insets";
import { phoneGlass } from "./rn";

// A Stella View opened on the phone (from the Apps tab, or a chat card's open button): the whole
// screen, as an app is on a phone, rather than the desktop's floating viewer. It is the shared
// view surface (desktop-rune/ui/views/ViewTabContent: the running view, Undo, History and Share)
// under a back button and the view's title, sliding in from the edge. Every way of opening a view
// goes through the file viewer (`openDisplayPayloadTab`), so this takes view files from there.

type Shown = { filePath: string; title: string };

let shown: Shown | null = null;
let open = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const phoneViewScreen = {
  open(view: Shown) {
    shown = view;
    open = true;
    emit();
  },
  close() {
    if (!open) return;
    open = false;
    emit();
  },
  isOpen: () => open,
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const readOpen = () => open;
const readShown = () => shown;

/** When the person last pressed anything: a view the viewer opens soon after was opened by them. */
let lastPress = -Infinity;
onEngineEvent("ev", (e) => {
  if (e.e === "press") lastPress = performance.now();
});
/** How soon after a press a view opening counts as the person's (the Apps list reads the view's newest version first). */
const OPENED_WITHIN_MS = 15_000;

/**
 * Takes each view the file viewer opens, and shows it here instead. One the viewer opens on its
 * own (restoring what was open at launch, or an agent's) is let go: the person stays where they are.
 */
function useTakeViewsFromViewer() {
  const { fileId } = useFileViewer();
  const { tabs } = useDisplayTabList();
  useLayoutEffect(() => {
    if (!fileId) return;
    const tab = tabs.find((t) => t.id === fileId);
    const payload = tab?.payload;
    if (payload?.kind !== "canvas-html" || !isViewFile(payload.filePath)) return;
    const at = performance.now();
    fileViewer.closeItem(fileId);
    // The press that opened it may still be on its way to its listeners: decide once it has been heard.
    setTimeout(() => {
      if (at - lastPress < OPENED_WITHIN_MS) phoneViewScreen.open({ filePath: payload.filePath, title: tab?.title ?? "" });
    }, 0);
  }, [fileId, tabs]);
}

const BUTTON = 44;

function ViewTitlePill({ title }: { title: string }) {
  const t = useTokens();
  const m = phoneGlass(t);
  const backdrop = useGlassBackdrop();
  return (
    <row grow={1} minW={0} h={BUTTON} px={14} align="center" radius={BUTTON / 2} fx={m.fx} fill={m.fill ?? "transparent"} border={m.border} onBackdrop={backdrop}>
      <GlassSheen radius={BUTTON / 2} />
      <text role="heading" {...look(14, 600, { em: -0.015 })} color={t.c.textStrong} maxLines={1} truncate>
        {title}
      </text>
    </row>
  );
}

function ViewComposerBar() {
  const chat = useChatRuntime();
  const { state } = useUiState();
  const message = useComposerMessage(chat.composer.messageStore);
  const handleSend = useCallback(() => chat.composer.onSend(), [chat.composer]);
  return (
    <AdaptiveGlass>
      <Composer
        variant="viewer"
        placeholderOverride="Ask Stella about this view…"
        message={message}
        setMessage={chat.composer.setMessage}
        chatContext={chat.composer.chatContext}
        setChatContext={chat.composer.setChatContext}
        selectedText={chat.composer.selectedText}
        setSelectedText={chat.composer.setSelectedText}
        isStreaming={chat.conversation.streaming.isStreaming}
        canSubmit={chat.composer.canSubmit}
        conversationId={state.conversationId}
        onSend={handleSend}
        onStop={chat.composer.onStop}
      />
    </AdaptiveGlass>
  );
}

export function PhoneViewScreen({ width, insets, raise, BackButton }: { width: number; insets: PhoneInsets; raise: number; BackButton: (p: { id: string; label: string; onPress: () => void }) => ReactNode }) {
  useTakeViewsFromViewer();
  const t = useTokens();
  const tr = useT();
  const isOpen = useSyncExternalStore(subscribe, readOpen, readOpen);
  const view = useSyncExternalStore(subscribe, readShown, readShown);
  // The view keeps running while the screen slides away, then lets go.
  const [mounted, setMounted] = useState<Shown | null>(view);
  useEffect(() => {
    if (isOpen) {
      setMounted(view);
      return;
    }
    const timer = setTimeout(() => setMounted(null), 450);
    return () => clearTimeout(timer);
  }, [isOpen, view]);
  const current = isOpen ? view : mounted;
  const base = phoneBottomBarBase(insets.bottom);
  const composerBottom = base + 10;
  // Top of viewport stays completely free of chrome; controls sit in the bottom thumb zone above the persistent tab bar + composer.
  const viewerInsets = useMemo(
    () => ({ top: insets.top + 8, bottom: composerBottom + 56 + 8 + BUTTON + 20, safeTop: insets.top, mediaBottom: composerBottom + 56 + 8 + BUTTON + 10, chromeHidden: false }),
    [insets.top, composerBottom],
  );
  return (
    <col
      id="phone-view-screen"
      role="dialog"
      label={current?.title ?? ""}
      fixed
      inset={0}
      raise={raise}
      fill={t.c.background}
      x={isOpen ? 0 : width + 24}
      motion={{ dur: 0.38, bounce: 0.06 }}
      inert={!isOpen}
      hidden={!current}
      pl={insets.left}
      pr={insets.right}
    >
      <ViewerInsetsContext.Provider value={viewerInsets}>
        <col grow={1} minH={0} w="full" pt={viewerInsets.top} pb={viewerInsets.bottom}>
          {current ? <ViewTabContent key={current.filePath} filePath={current.filePath} /> : null}
        </col>
      </ViewerInsetsContext.Provider>
      {current && isOpen ? (
        <col absolute={{ left: 0, right: 0, bottom: 0 }} pb={composerBottom} keyboard={{ lift: base }} raise={raise + 1}>
          <row id="phone-view-screen-bar" w="full" px={8} mb={8} gap={8} h={BUTTON} align="center">
            <BackButton id="phone-view-screen-back" label={tr("common.back")} onPress={() => phoneViewScreen.close()} />
            <AdaptiveGlass>
              <ViewTitlePill title={current?.title ?? ""} />
            </AdaptiveGlass>
          </row>
          <ViewComposerBar />
        </col>
      ) : null}
    </col>
  );
}
