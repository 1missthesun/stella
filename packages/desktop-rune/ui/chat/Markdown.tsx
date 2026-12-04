import { memo, useCallback, useMemo, useState } from "react";
import { isCloudWorkspacePath } from "@stella/contracts/cloud-world-paths";
import { openCloudAppPanel } from "@/features/cloud/open-cloud-app-panel";
import { maybeHandleCanvasShareUrl } from "@/features/canvas-share/open-shared-canvas";
import { normalizedHttpUrl, openUrlInStellaBrowser } from "@/features/chat/lib/stella-web-links";
import { openLocalPath, showOpenPathError } from "@/features/chat/lib/open-local-path";
import { useOpenConversationFile } from "@/features/cloud/use-cloud-drive-open";
import { driveLinkEntry } from "@/features/workspace-display/derive-conversation-files";
import { shouldUseBoundedMarkdownPlaintext } from "@/features/chat/streaming/markdown-chunks";
import { translateNow } from "@/shared/i18n";
import { derive, useTokens } from "../theme";
import { markdownStyle, tableWidthStyle, useCodeActions, useTableActions, type ChatText } from "../kit";
import { fetchedImageSources, prepareChatMarkdown, stellaAppSlug, stellaFilePath } from "./markdown-source";
import { BUBBLE_FEATURES, CHAT_TABLE_HEADER_WEIGHT, useChatSurfaceLook } from "./chat-text";
import { rune } from "./engine";
import { onPhone } from "../shell/phone";
import { plainEmoteText } from "@stella/contracts/emotes";
import { useEmoteLookup, useEmoteSources } from "@/features/emotes/emotes-store";

interface MarkdownProps {
  text: string;
  cacheKey?: string;
  hideHorizontalRules?: boolean;
  hiddenFilePaths?: readonly string[];
  chat?: ChatText;
  onContextMenu?: (at: { x: number; y: number }) => void;
  /** Inside the timeline's selection group: a selection runs on across messages, as the page's does. */
  joinSelection?: boolean;
  /** Text this long or longer is drawn as plain text, unparsed (a chat reply's bound by default). */
  plainTextFrom?: number;
  /** The most width the Markdown may take, when its tables need it: they wrap their prose to it, and scroll sideways only when their longest words don't fit (`tableWidthStyle`). */
  textWidth?: number;
  /** In a paired computer's chat (that chat): its Drive links open from that computer's own Drive. */
  driveOwner?: string | null;
}

/** Opens a chat web link as a reply's links open: a Safari sheet on a phone, else in Stella's browser, or the system browser without one. */
export const openChatWebLink = (url: string) => {
  if (maybeHandleCanvasShareUrl(url)) return;
  // A phone opens a reply's web link in a Safari sheet, as packages/mobile's `openWebLink` does.
  if (onPhone()) return void rune().shell.openExternal(url, { inApp: true });
  const api = window.desktop?.browserView;
  if (!api) {
    void window.desktop?.system?.openExternal(url);
    return;
  }
  void openUrlInStellaBrowser(url, api).catch(() => window.desktop?.system?.openExternal(url));
};

const openLocal = (filePath: string) => {
  if (isCloudWorkspacePath(filePath)) {
    showOpenPathError(translateNow("app.chat.fileLink.cloudWorkspaceOnly"));
    return;
  }
  void openLocalPath(filePath).then((error) => {
    if (error) showOpenPathError(error);
  });
};

/** desktop-ui's chat `Markdown` (Streamdown, static) on the engine's Markdown, with Stella's file and app links. */
export const Markdown = memo(function Markdown({ text, cacheKey, hideHorizontalRules = false, hiddenFilePaths, chat: chatOverride, onContextMenu, joinSelection = false, plainTextFrom, textWidth, driveOwner }: MarkdownProps) {
  const t = useTokens();
  const surface = useChatSurfaceLook();
  const chat = chatOverride ?? surface.markdown;
  const [anonKey] = useState(() => `md-${Math.random().toString(36).slice(2)}`);
  const openFile = useOpenConversationFile();
  const tables = useTableActions(`md:${cacheKey ?? anonKey}`);
  const style = derive(t, `chat-markdown:${chat.size}:${chat.color ?? ""}`, (t) => ({
    ...markdownStyle(t, chat, false),
    body: { ...markdownStyle(t, chat, false).body, features: BUBBLE_FEATURES },
    codeMargin: [16, 16],
    tableMargin: [16, 16],
    tableHeaderWeight: CHAT_TABLE_HEADER_WEIGHT,
    tableFrame: { ...markdownStyle(t, chat, false).tableFrame, actionsFill: t.c.chatAssistantBubbleFillTop },
  }));
  const code = useCodeActions();
  const mdStyle = useMemo(() => {
    const framed = code.withCopied(tables.withFrame(style));
    const sized = textWidth ? { ...framed, ...tableWidthStyle(t, textWidth) } : framed;
    return joinSelection ? { ...sized, joinSelection } : sized;
  }, [t, style, tables.withFrame, code.withCopied, joinSelection, textWidth]);
  const linkStyles = derive(t, "chat-markdown-links", (t) => [{ prefix: "stella-file:", color: t.c.textInteractive, underline: t.c.textInteractive }]);
  const hiddenKey = hiddenFilePaths?.join("\0") ?? "";
  const emoteLookup = useEmoteLookup();
  const emotes = useEmoteSources();
  const source = useMemo(
    () => plainEmoteText(prepareChatMarkdown(text, { hideHorizontalRules, hiddenFilePaths: hiddenKey ? hiddenKey.split("\0") : [] }), emoteLookup),
    [hiddenKey, hideHorizontalRules, text, emoteLookup],
  );
  const images = useMemo(() => fetchedImageSources(source), [source]);
  const onLink = useCallback(
    (href: string) => {
      const slug = stellaAppSlug(href);
      if (slug) return openCloudAppPanel({ appId: slug });
      const filePath = stellaFilePath(href);
      if (filePath !== null) {
        const driveEntry = driveLinkEntry(filePath, Date.now(), driveOwner);
        if (driveEntry) {
          void openFile(driveEntry);
          return;
        }
        return openLocal(filePath);
      }
      const url = normalizedHttpUrl(href);
      if (url) return openChatWebLink(url);
      void rune().shell.openExternal(href);
    },
    [driveOwner, openFile],
  );
  if (plainTextFrom === undefined ? shouldUseBoundedMarkdownPlaintext(text.length) : text.length >= plainTextFrom) {
    return (
      <text {...surface.text} color={t.c.chatAssistantBubbleText} features={BUBBLE_FEATURES} wrapAnywhere selectable onContextMenu={onContextMenu}>
        {plainEmoteText(text, emoteLookup)}
      </text>
    );
  }
  return (
    <>
      <markdown id={`md:${cacheKey ?? anonKey}`} src={source} selectable wrapAnywhere mdStyle={mdStyle} linkStyles={linkStyles} images={images} emotes={emotes} imageRadius={6} onLink={onLink} onCodeAction={code.onCodeAction} onTableAction={tables.onTableAction} onContextMenu={onContextMenu} w="fit" maxW="full" />
      {tables.overlay}
    </>
  );
});
