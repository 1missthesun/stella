import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DisplayTabPayload } from "@stella/contracts/desktop/display-payload";
import { driveLinkTarget } from "@stella/contracts/cloud-world-paths";
import type { ChatContext } from "@/shared/types/electron";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { useUiState } from "@/context/ui-state";
import { getComposerAppSelections } from "@/features/chat/composer-context";
import { useComposerMessage } from "@/features/chat/hooks/use-composer-message-state";
import { DOCKED, fileViewer, VIEWER_SELECTION_SURFACE, type ViewerSurface } from "@/features/workspace-display/file-viewer-store";
import type { FileEntry } from "@/features/workspace-display/files-index";
import { useViewerItem, viewerItems } from "@/features/workspace-display/viewer-items";
import type { DisplayTab } from "@/features/workspace-display/types";
import { publicDriveLink, publicFileLink } from "@/features/cloud/file-share-link";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { translateNow, useT } from "@/shared/i18n";
import { fileMenu, linkMenu, type MenuBuilder, type MenuSection } from "@/platform/context-menu";
import { openExternalUrl } from "@/platform/electron/open-external";
import { ViewerItemContext, ViewerSurfaceContext } from "@/shell/workspace-stage/viewer-item-context";
import { showSibling, useViewerSiblings } from "@/shell/workspace-stage/viewer-siblings";
import { useGeometry } from "../../replace/shell/workspace-stage/viewer-geometry";
import { DisplayTabIcon } from "../../features/workspace-display/icons";
import { Composer } from "../../chat/Composer";
import { DropdownMenu, Icon, Icons, MenuItem, MenuSeparator, RetainedSurface, withStroke, type IconData } from "../../kit";
import { alpha, derive, look, mixOklch, useTokens, type Tokens } from "../../theme";
import { AdaptiveGlass, chromeGlass, GlassSheen, useGlassBackdrop } from "../glass";
import { usePhoneSafeBottom, usePhoneSafeTop, ViewerInsetsContext } from "../phone";
import { DeferredDisplayContent } from "../sidebar-sections/DeferredDisplayContent";
import { deferStripThumbnails, pngAspect, useDriveStripThumbnail, useStripThumbnail } from "./strip-thumbnails";

type DragEvent = { phase: string; dx: number; dy: number; x: number; y: number };
type ChatAppSelection = NonNullable<ChatContext["appSelections"]>[number];
export type PhoneViewerPlacedBody = { item: DisplayTab; surface: ViewerSurface; active: boolean };

const IMMEDIATE_KINDS: ReadonlySet<DisplayTab["kind"]> = new Set(["image", "video", "audio"]);

// Over the phone's tab pages (40), bars (41), view screen (42), drawer veil (60) and chevron (64).
const VIEWER_RAISE = 70;
const CHROME_RAISE = 90;
const SHEET_OPEN = { dur: 0.32, bounce: 0 };
const SHEET_CLOSE = { dur: 0.24, bounce: 0 };
const DISMISS_PULL = 76;
const TOP_CONTROL_H = 44;
const TOP_GAP = 6;
const ACTION_PILL_H = 38;
const COMPOSER_PILL_H = 56;
const STRIP_TILE = 46;
const NEAR_ITEMS = 18;
const NOTHING = () => {};

/** Crisp iOS-style gallery/filmstrip glyph for toggling the on-demand thumbnail strip. */
const FilmstripIcon: IconData = {
  name: "viewer/filmstrip",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="7" height="7" rx="2"/><rect x="13.5" y="4.5" width="7" height="7" rx="2"/><rect x="3.5" y="14.5" width="7" height="7" rx="2"/><rect x="13.5" y="14.5" width="7" height="7" rx="2"/></g>`,
};

/** Liquid Glass material tuned for floating viewer pills over photography, PDFs, HTML and code. */
function viewerGlass(t: Tokens) {
  return derive(t, "phone-viewer-glass", (k) => {
    const m = chromeGlass(k).controls;
    const glass = m.fx && "glass" in m.fx ? m.fx.glass : undefined;
    if (!glass) return m;
    return {
      ...m,
      fx: {
        ...m.fx,
        glass: {
          ...glass,
          // Keep the luminous optical rim crisp on photos/documents without feeling heavy on pure black.
          rim: k.dark ? 0.52 : 0.88,
          shadow: k.dark ? 0.2 : 0.075,
        },
      },
    };
  });
}

const stripLook = (t: Tokens) =>
  derive(t, "phone-viewer-strip", (k) => ({
    item: mixOklch(k.c.foreground, 8, "transparent"),
    itemRing: mixOklch(k.c.foreground, 18, "transparent"),
    empty: mixOklch(k.c.foreground, 10, "transparent"),
  }));

const useDelayedHidden = (visible: boolean, ms: number) => {
  const [hidden, setHidden] = useState(!visible);
  useEffect(() => {
    if (visible) {
      setHidden(false);
      return;
    }
    const timer = setTimeout(() => setHidden(true), ms);
    return () => clearTimeout(timer);
  }, [visible, ms]);
  return hidden;
};

const fileNameOf = (path: string): string => path.split(/[\\/]/).pop() || path;

const payloadPath = (payload: DisplayTabPayload | undefined): string | null => {
  if (!payload) return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.filePath === "string") return record.filePath;
  if (payload.kind === "media") {
    const asset = payload.asset as Record<string, unknown>;
    if (typeof asset.filePath === "string") return asset.filePath;
    if (Array.isArray(asset.filePaths) && typeof asset.filePaths[0] === "string") return asset.filePaths[0];
  }
  if (payload.kind === "url" && typeof record.url === "string") return record.url;
  return null;
};

const localFilePath = (payload: DisplayTabPayload | undefined): string | null => (payload?.kind === "url" ? null : payloadPath(payload));

const readFileBlob = async (path: string): Promise<Blob | null> => {
  const read = await window.electronAPI?.display?.readFile?.(path, { conversationId: null });
  if (!read || read.missing) return null;
  const bytes = read.bytes;
  const part = bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);
  return new Blob([part], { type: read.mimeType || "application/octet-stream" });
};

const errorText = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);

const withViewerSelection = (prev: ChatContext | null, itemId: string, selection: ChatAppSelection | null): ChatContext | null => {
  const current = getComposerAppSelections(prev);
  const others = current.filter((entry) => entry.surface !== VIEWER_SELECTION_SURFACE || entry.anchor?.path !== itemId);
  return { ...(prev ?? { window: null }), appSelection: null, appSelections: selection ? [...others, selection] : others };
};

function useViewerChatAttachment(item: DisplayTab): { added: boolean; toggle: () => void } | null {
  const chat = useChatRuntime();
  const { detail } = useViewerItem(item.id);
  const setChatContext = chat.composer.setChatContext;
  const added = getComposerAppSelections(chat.composer.chatContext).some((entry) => entry.surface === VIEWER_SELECTION_SURFACE && entry.anchor?.path === item.id);
  const toggle = useCallback(() => {
    if (added) {
      setChatContext((prev) => withViewerSelection(prev, item.id, null));
      return;
    }
    const label = detail ? `${item.title} · ${detail}` : item.title;
    const path = payloadPath(item.payload);
    setChatContext((prev) =>
      withViewerSelection(prev, item.id, {
        label,
        snapshot: [`The user attached this from Stella's viewer: ${label}.`, path ? `Location: ${path}` : null].filter(Boolean).join("\n"),
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        surface: VIEWER_SELECTION_SURFACE,
        anchor: { kind: VIEWER_SELECTION_SURFACE, path: item.id },
      }),
    );
  }, [added, detail, item, setChatContext]);
  if (item.kind === "chat" || item.kind === "home") return null;
  return { added, toggle };
}

type ThumbSource = { kind: "image" | "video" | "pdf"; filePath: string; drivePath: string | null };

const thumbSourceOf = (entry: FileEntry): ThumbSource | null => {
  const payload = entry.payload;
  const drivePath = payload.cloudDrivePath ?? null;
  if (payload.kind === "media" && payload.asset.kind === "image" && payload.asset.filePaths[0]) return { kind: "image", filePath: payload.asset.filePaths[0], drivePath };
  if (payload.kind === "media" && payload.asset.kind === "video") return { kind: "video", filePath: payload.asset.filePath, drivePath };
  if (payload.kind === "pdf") return { kind: "pdf", filePath: payload.filePath, drivePath };
  return null;
};

const extensionOf = (entry: FileEntry): string | null => {
  const payload = entry.payload as Record<string, unknown>;
  const path = typeof payload.filePath === "string" ? payload.filePath : entry.title;
  const match = /\.([a-z0-9]{1,5})$/i.exec(path);
  return match ? match[1]!.toUpperCase() : null;
};

function ThumbImage({ url }: { url: string | null }) {
  const l = stripLook(useTokens());
  return url ? <image src={url} fit="cover" w="full" h="full" /> : <box w="full" h="full" fill={l.empty} />;
}

function Thumb({ source }: { source: ThumbSource }) {
  const local = useStripThumbnail(source.kind, source.filePath, !source.drivePath);
  const drive = useDriveStripThumbnail(source.kind, source.drivePath ?? "", Boolean(source.drivePath));
  return <ThumbImage url={source.drivePath ? drive : local} />;
}

function PageThumb({ source, size }: { source: ThumbSource; size: number }) {
  const local = useStripThumbnail(source.kind, source.filePath, !source.drivePath);
  const drive = useDriveStripThumbnail(source.kind, source.drivePath ?? "", Boolean(source.drivePath));
  const url = source.drivePath ? drive : local;
  if (!url) return null;
  const aspect = pngAspect(url);
  return (
    <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} fill="#ffffff" clip={0}>
      {aspect && aspect > 1 ? <image src={url} w={size} h={size * aspect} /> : <image src={url} fit="cover" w="full" h="full" />}
    </box>
  );
}

const filmstripItemId = (entry: FileEntry) => `phone-viewer-strip-item-${entry.id}`;

function FilmstripTile({ entry, current, fromId, near }: { entry: FileEntry; current: boolean; fromId: string; near: boolean }) {
  const t = useTokens();
  const l = stripLook(t);
  const source = thumbSourceOf(entry);
  const ext = source && source.kind !== "pdf" ? null : extensionOf(entry);
  return (
    <box
      id={filmstripItemId(entry)}
      role="button"
      label={entry.title}
      selected={current}
      focusable
      w={STRIP_TILE}
      h={STRIP_TILE}
      shrink={false}
      radius={11}
      clip={11}
      center
      fill={l.item}
      opacity={current ? 1 : 0.82}
      scale={current ? 1.03 : 1}
      pressScale={0.93}
      shadows={
        current
          ? [
              { x: 0, y: 0, blur: 0, spread: 1.5, color: t.c.background },
              { x: 0, y: 0, blur: 0, spread: 3.2, color: t.c.primary },
            ]
          : [{ x: 0, y: 0, blur: 0, spread: 1, color: l.itemRing, inset: true }]
      }
      motion={{ dur: 0.16 }}
      onPress={current ? undefined : () => showSibling(fromId, entry)}
    >
      {source && source.kind !== "pdf" ? (
        near ? <Thumb source={source} /> : <box w="full" h="full" fill={l.empty} />
      ) : (
        <col align="center" gap={2}>
          <DisplayTabIcon kind={entry.kind} size={16} color={t.c.textWeak} />
          {ext ? (
            <text size={8.5} weight={600} tracking={0.34} lineHeight={8.5} color={t.c.textWeak}>
              {ext}
            </text>
          ) : null}
        </col>
      )}
      {source?.kind === "pdf" && near ? <PageThumb source={source} size={STRIP_TILE} /> : null}
      {source?.kind === "video" ? (
        <box absolute={{ right: 3, bottom: 3 }} w={15} h={15} radius={8} center fill="#0000008c">
          <Icon icon={Icons.stella.Play} size={9} color="#ffffff" />
        </box>
      ) : null}
    </box>
  );
}

/** Floating horizontal Liquid Glass filmstrip: 0 px when closed, smoothly revealed above the bottom action row on tap. */
function FloatingFilmstrip({ item, items, index }: { item: DisplayTab; items: readonly FileEntry[]; index: number }) {
  const t = useTokens();
  const m = viewerGlass(t);
  const current = items[index] ?? null;

  useLayoutEffect(() => {
    deferStripThumbnails();
  }, [item.id]);

  useEffect(() => {
    if (current) void stella.engine.scroll.intoView(filmstripItemId(current)).catch(() => {});
  }, [current]);

  return (
    <AdaptiveGlass>
      <FloatingFilmstripShell item={item} items={items} index={index} material={m} />
    </AdaptiveGlass>
  );
}

function FloatingFilmstripShell({ item, items, index, material }: { item: DisplayTab; items: readonly FileEntry[]; index: number; material: ReturnType<typeof viewerGlass> }) {
  const backdrop = useGlassBackdrop();
  return (
    <row
      id="phone-viewer-filmstrip"
      role="navigation"
      label="Session files"
      selfAlign="center"
      maxW="100%"
      mx={12}
      mb={8}
      radius={20}
      px={10}
      py={8}
      fx={material.fx}
      // Transparent fill marks the glass pill as painting over WKWebView so webCuts cuts its rounded shape cleanly.
      fill={material.fill ?? "transparent"}
      border={material.border}
      onBackdrop={backdrop}
      enter={{ opacity: 0, y: 12, scale: 0.96, dur: 0.24, bounce: 0.08 }}
      exit={{ opacity: 0, y: 10, scale: 0.97, dur: 0.16 }}
    >
      <GlassSheen radius={20} />
      <row id="phone-viewer-filmstrip-list" role="list" align="center" gap={9} px={3} py={3} minW={0} maxW="100%" clip={12} scrollX>
        {items.map((entry, at) => (
          <FilmstripTile key={entry.id} entry={entry} current={entry.id === item.id} fromId={item.id} near={Math.abs(at - index) <= NEAR_ITEMS} />
        ))}
      </row>
    </row>
  );
}

/** A floating Liquid Glass pill or circular button that cuts out of WKWebView cleanly and adapts to the backdrop. */
function GlassPillButton({
  id,
  label,
  icon,
  text,
  active = false,
  disabled = false,
  spin = false,
  height = ACTION_PILL_H,
  iconSize = 15.5,
  onPress,
}: {
  id: string;
  label: string;
  icon: IconData;
  text?: string;
  active?: boolean;
  disabled?: boolean;
  spin?: boolean;
  height?: number;
  iconSize?: number;
  onPress: () => void;
}) {
  return (
    <AdaptiveGlass>
      <GlassPillButtonInner id={id} label={label} icon={icon} text={text} active={active} disabled={disabled} spin={spin} height={height} iconSize={iconSize} onPress={onPress} />
    </AdaptiveGlass>
  );
}

function GlassPillButtonInner({
  id,
  label,
  icon,
  text,
  active,
  disabled,
  spin,
  height,
  iconSize,
  onPress,
}: {
  id: string;
  label: string;
  icon: IconData;
  text?: string;
  active: boolean;
  disabled: boolean;
  spin: boolean;
  height: number;
  iconSize: number;
  onPress: () => void;
}) {
  const t = useTokens();
  const m = viewerGlass(t);
  const backdrop = useGlassBackdrop();
  const color = active ? t.c.primary : t.c.textStrong;
  const r = height / 2;
  const iconOnly = !text;
  return (
    <row
      id={id}
      role="button"
      label={label}
      focusable={!disabled}
      disabled={disabled}
      h={height}
      w={iconOnly ? height : undefined}
      px={iconOnly ? 0 : 13}
      gap={6}
      align="center"
      justify="center"
      shrink={false}
      radius={r}
      fx={m.fx}
      fill={m.fill ?? "transparent"}
      border={m.border}
      onBackdrop={backdrop}
      opacity={disabled ? 0.45 : 1}
      pressScale={0.93}
      onPress={disabled ? undefined : onPress}
    >
      <GlassSheen radius={r} />
      <Icon icon={withStroke(icon, 1.85)} size={iconSize} color={color} spin={spin ? 0.85 : undefined} />
      {text ? (
        <text {...look(13, 600, { em: -0.015 })} color={color} nowrap>
          {text}
        </text>
      ) : null}
    </row>
  );
}

/** Floating top Liquid Glass header: close circle + title pill (draggable down to dismiss) + optional thumbnails toggle pill. */
function FloatingTopHeader({
  item,
  safeTop,
  viewportWidth,
  status,
  meta,
  siblingCount,
  siblingIndex,
  stripOpen,
  onToggleStrip,
  onPull,
  onClose,
}: {
  item: DisplayTab;
  safeTop: number;
  viewportWidth: number;
  status: string | null;
  meta: string | null;
  siblingCount: number;
  siblingIndex: number;
  stripOpen: boolean;
  onToggleStrip: () => void;
  onPull: (d: DragEvent) => void;
  onClose: () => void;
}) {
  const hasSiblings = siblingCount > 1;
  // Keep title pill nicely proportioned between close circle (left) and gallery toggle (right).
  const sideReserve = hasSiblings ? 44 + 74 + 32 : 44 + 44 + 32;
  const titleMaxW = Math.max(120, viewportWidth - sideReserve - 24);
  return (
    <row id="phone-viewer-top-bar" absolute={{ left: 12, right: 12, top: safeTop + TOP_GAP }} h={TOP_CONTROL_H} align="center" justify="between" gap={8} raise={CHROME_RAISE}>
      <GlassPillButton id="phone-viewer-close" label="Close" icon={Icons.stella.X} height={TOP_CONTROL_H} iconSize={18} onPress={onClose} />

      <AdaptiveGlass>
        <FloatingTitlePill item={item} maxW={titleMaxW} status={status} meta={meta} onPull={onPull} />
      </AdaptiveGlass>

      {hasSiblings ? (
        <AdaptiveGlass>
          <StripTogglePill count={siblingCount} index={siblingIndex} open={stripOpen} onPress={onToggleStrip} />
        </AdaptiveGlass>
      ) : (
        <box w={TOP_CONTROL_H} h={TOP_CONTROL_H} shrink={false} inert />
      )}
    </row>
  );
}

function FloatingTitlePill({ item, maxW, status, meta, onPull }: { item: DisplayTab; maxW: number; status: string | null; meta: string | null; onPull: (d: DragEvent) => void }) {
  const t = useTokens();
  const m = viewerGlass(t);
  const backdrop = useGlassBackdrop();
  const subtitle = status ?? meta;
  return (
    <row
      id="phone-viewer-title-pill"
      h={TOP_CONTROL_H}
      maxW={maxW}
      px={15}
      gap={7}
      align="center"
      justify="center"
      shrink
      radius={TOP_CONTROL_H / 2}
      fx={m.fx}
      fill={m.fill ?? "transparent"}
      border={m.border}
      onBackdrop={backdrop}
      onDrag={onPull}
    >
      <GlassSheen radius={TOP_CONTROL_H / 2} />
      <DisplayTabIcon kind={item.kind} size={14} color={t.c.textWeak} />
      <text {...look(13.5, 600, { em: -0.015 })} color={t.c.textStrong} nowrap truncate shrink minW={0}>
        {item.title}
      </text>
      {subtitle ? (
        <text {...look(12, 500)} color={status ? t.c.primary : t.c.textWeak} nowrap shrink={false} enter="fade">
          {subtitle}
        </text>
      ) : null}
    </row>
  );
}

function StripTogglePill({ count, index, open, onPress }: { count: number; index: number; open: boolean; onPress: () => void }) {
  const t = useTokens();
  const m = viewerGlass(t);
  const backdrop = useGlassBackdrop();
  const fg = open ? t.c.primary : t.c.textStrong;
  return (
    <row
      id="phone-viewer-strip-toggle"
      role="button"
      label={open ? "Hide thumbnails" : "Show thumbnails"}
      checked={open}
      focusable
      h={TOP_CONTROL_H}
      minW={TOP_CONTROL_H}
      px={12}
      gap={5}
      align="center"
      justify="center"
      shrink={false}
      radius={TOP_CONTROL_H / 2}
      fx={m.fx}
      fill={m.fill ?? "transparent"}
      border={m.border}
      onBackdrop={backdrop}
      pressScale={0.92}
      onPress={onPress}
    >
      <GlassSheen radius={TOP_CONTROL_H / 2} />
      <Icon icon={FilmstripIcon} size={15.5} color={fg} />
      <text {...look(12.5, 600)} features="'tnum' 1" color={fg} nowrap>
        {`${index + 1}/${count}`}
      </text>
    </row>
  );
}

/** Anchored Liquid Glass prompt bar inside the full-bleed viewer, backed by the live chat runtime. */
const ViewerComposer = memo(function ViewerComposer({ onSent }: { onSent: () => void }) {
  const chat = useChatRuntime();
  const { state } = useUiState();
  const message = useComposerMessage(chat.composer.messageStore);
  const handleSend = useCallback(() => {
    chat.composer.onSend();
    onSent();
  }, [chat.composer, onSent]);
  return (
    <AdaptiveGlass>
      <Composer
        variant="viewer"
        placeholderOverride="Ask Stella about this…"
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
});

function ViewerBody({ item, surface, active }: { item: DisplayTab; surface: ViewerSurface; active: boolean }) {
  useLayoutEffect(() => () => viewerItems.setMenu(item.id, null), [item.id]);
  return (
    <RetainedSurface id={`file-viewer-item-${surface === DOCKED ? "docked" : "window"}-${item.id}`} active={active} layered>
      <ViewerSurfaceContext value={surface}>
        <ViewerItemContext value={item.id}>
          <DeferredDisplayContent render={item.render} immediate={IMMEDIATE_KINDS.has(item.kind)} />
        </ViewerItemContext>
      </ViewerSurfaceContext>
    </RetainedSurface>
  );
}

/** Contextual floating action pills right above the bottom composer. */
function FloatingActionRow({ item, onStatus }: { item: DisplayTab; onStatus: (msg: string) => void }) {
  const t = useT();
  const tk = useTokens();
  const { actions } = useViewerItem(item.id);
  const drivePath = item.payload?.cloudDrivePath ?? null;
  const path = drivePath ?? payloadPath(item.payload);
  const filePath = drivePath ? null : localFilePath(item.payload);
  const attachment = useViewerChatAttachment(item);
  const [sharing, setSharing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    setSharing(false);
    setOpening(false);
    setCopied(false);
    setArmed(false);
    setMenuOpen(false);
  }, [item.id]);

  const canSave = Boolean(filePath && window.electronAPI?.system?.saveFileAs);
  const canShare = Boolean(drivePath || filePath);
  const canOpenBrowser = item.payload?.kind === "url" || (Boolean(drivePath) && item.kind === "canvas");
  const remove = actions?.remove;
  const hasMenu = Boolean(path || remove);

  const download = useCallback(async () => {
    if (!filePath) return;
    const result = await window.electronAPI?.system?.saveFileAs?.(filePath, fileNameOf(filePath));
    if (!result || result.canceled) return;
    onStatus(result.ok ? "Saved" : (result.error ?? "Couldn't save"));
  }, [filePath, onStatus]);

  const share = useCallback(() => {
    if (sharing) return;
    const link = drivePath
      ? publicDriveLink(drivePath)
      : filePath
        ? publicFileLink(filePath, null).catch(async () => publicFileLink(filePath, await readFileBlob(filePath)))
        : null;
    if (!link) return;
    setSharing(true);
    const copiedLink = copyTextToClipboard(link);
    void (async () => {
      try {
        await link;
        onStatus((await copiedLink) ? "Link copied" : "Link ready");
      } catch (err) {
        onStatus(errorText(err, "Couldn't share"));
      } finally {
        setSharing(false);
      }
    })();
  }, [drivePath, filePath, onStatus, sharing]);

  const openInBrowser = useCallback(() => {
    if (opening) return;
    if (item.payload?.kind === "url" && path) {
      openExternalUrl(path);
      return;
    }
    if (!drivePath) return;
    setOpening(true);
    void publicDriveLink(drivePath)
      .then((url) => openExternalUrl(url))
      .catch((err) => onStatus(errorText(err, "Couldn't open")))
      .finally(() => setOpening(false));
  }, [drivePath, item.payload?.kind, onStatus, opening, path]);

  const copyBody = useCallback(async () => {
    if (!actions?.copy) return;
    try {
      await actions.copy();
      setCopied(true);
      onStatus("Copied");
      setTimeout(() => setCopied(false), 1600);
    } catch (err) {
      onStatus(errorText(err, "Couldn't copy"));
    }
  }, [actions, onStatus]);

  const copyPath = useCallback(async () => {
    if (!path) return;
    if (await copyTextToClipboard(path)) onStatus(item.payload?.kind === "url" ? "Link copied" : "Path copied");
  }, [item.payload?.kind, onStatus, path]);

  const buildMenu: MenuBuilder = async () => {
    const sections: MenuSection[] = [];
    if (actions?.copy) sections.push([{ label: actions.copyLabel ?? translateNow("contextMenu.copy"), run: copyBody }]);
    if (item.payload?.kind === "url" && path) {
      sections.push(linkMenu(path).slice(1));
    } else if (filePath || drivePath) {
      sections.push(
        ...(await fileMenu(drivePath ? driveLinkTarget(drivePath) : filePath!, {
          addToChat: attachment
            ? { label: attachment.added ? translateNow("contextMenu.removeFromChat") : translateNow("contextMenu.addToChat"), run: attachment.toggle }
            : null,
        })()),
      );
      sections.push([{ label: translateNow("contextMenu.copyPublicLink"), run: share }]);
    }
    sections.push([{ label: t("contextMenu.closeViewer"), run: () => fileViewer.close() }]);
    return sections;
  };
  useLayoutEffect(() => {
    viewerItems.setMenu(item.id, buildMenu);
  });

  const handleAttach = useCallback(() => {
    if (!attachment) return;
    const next = !attachment.added;
    attachment.toggle();
    onStatus(next ? "Added to chat" : "Removed");
  }, [attachment, onStatus]);

  return (
    <row id="phone-viewer-actions" selfAlign="center" align="center" gap={8} mb={8}>
      {attachment ? (
        <GlassPillButton
          id="phone-viewer-action-attach"
          label={attachment.added ? "Remove from chat" : "Attach to chat"}
          icon={attachment.added ? Icons.stella.Check : Icons.stella.Plus}
          text={attachment.added ? "In chat" : "Attach"}
          active={attachment.added}
          onPress={handleAttach}
        />
      ) : null}
      {canShare ? (
        <GlassPillButton
          id="phone-viewer-action-share"
          label="Share"
          icon={sharing ? Icons.stella.LoaderCircle : Icons.stella.Share}
          text="Share"
          disabled={sharing}
          spin={sharing}
          onPress={share}
        />
      ) : null}
      {actions?.copy ? (
        <GlassPillButton
          id="phone-viewer-action-copy"
          label={actions.copyLabel ?? "Copy"}
          icon={copied ? Icons.stella.Check : Icons.stella.Copy}
          active={copied}
          onPress={() => void copyBody()}
        />
      ) : null}
      {canSave ? (
        <GlassPillButton id="phone-viewer-action-save" label="Download" icon={Icons.stella.Download} onPress={() => void download()} />
      ) : canOpenBrowser ? (
        <GlassPillButton
          id="phone-viewer-action-open"
          label="Open in browser"
          icon={opening ? Icons.stella.LoaderCircle : Icons.stella.ExternalLink}
          disabled={opening}
          spin={opening}
          onPress={openInBrowser}
        />
      ) : null}
      {hasMenu ? (
        <DropdownMenu
          id="phone-viewer-more-menu"
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open);
            if (!open) setArmed(false);
          }}
          side="top"
          align="end"
          sideOffset={8}
          trigger={(trigger) => (
            <AdaptiveGlass>
              <MoreTriggerButton id={trigger.id} open={trigger.open} onPress={trigger.toggle} />
            </AdaptiveGlass>
          )}
        >
          {path ? (
            <MenuItem icon={Icons.stella.Link} onSelect={() => void copyPath()}>
              {item.payload?.kind === "url" ? "Copy link" : "Copy path"}
            </MenuItem>
          ) : null}
          {remove ? (
            <>
              {path ? <MenuSeparator /> : null}
              <MenuItem
                icon={Icons.stella.Trash2}
                destructive
                keepOpen={!armed}
                onSelect={() => {
                  if (!armed) {
                    setArmed(true);
                    return;
                  }
                  remove();
                }}
              >
                {armed ? "Tap again to delete" : "Delete"}
              </MenuItem>
            </>
          ) : null}
        </DropdownMenu>
      ) : null}
    </row>
  );
}

function MoreTriggerButton({ id, open, onPress }: { id: string; open: boolean; onPress: () => void }) {
  const t = useTokens();
  const m = viewerGlass(t);
  const backdrop = useGlassBackdrop();
  return (
    <box
      id={id}
      role="button"
      label="More"
      focusable
      w={ACTION_PILL_H}
      h={ACTION_PILL_H}
      radius={ACTION_PILL_H / 2}
      center
      shrink={false}
      fx={m.fx}
      fill={m.fill ?? "transparent"}
      border={m.border}
      onBackdrop={backdrop}
      pressScale={0.93}
      onPress={onPress}
    >
      <GlassSheen radius={ACTION_PILL_H / 2} />
      <Icon icon={withStroke(Icons.stella.MoreHorizontal, 1.85)} size={16} color={open ? t.c.primary : t.c.textStrong} />
    </box>
  );
}

/**
 * Full-bleed edge-to-edge Mobile Rune file viewer (X in-app sheet / iOS Safari feel):
 * - Content fills 100% of the viewport edge-to-edge with zero opaque bars.
 * - Top floating Liquid Glass header row: Close circle + Title pill + optional Thumbnails toggle.
 * - Bottom floating Liquid Glass stack: on-demand filmstrip (0 px by default) + contextual actions + anchored prompt composer.
 * - Scrollable content receives generous top/bottom insets via ViewerInsetsContext so nothing is ever trapped under floating controls.
 */
export function PhoneFullscreenViewer({ item, bodies, onContextMenu }: { item: DisplayTab | null; bodies: PhoneViewerPlacedBody[]; onContextMenu: (id: string, at: { x: number; y: number }) => void }) {
  const t = useTokens();
  const geo = useGeometry();
  const safeTop = usePhoneSafeTop();
  const safeBottom = usePhoneSafeBottom();
  const open = Boolean(item);
  const last = useRef<DisplayTab | null>(item);
  if (item) last.current = item;
  const gone = useDelayedHidden(open, 280);
  const shown = item ?? (gone ? null : last.current);
  const [pull, setPull] = useState<number | null>(null);
  const [stripOpen, setStripOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const { detail: meta } = useViewerItem(shown?.id ?? null);
  const { items: siblings, index: siblingIndex } = useViewerSiblings(shown?.id ?? "", shown?.kind ?? "text");
  const hasSiblings = siblingIndex !== -1 && siblings.length > 1;

  // Collapse the thumbnail strip whenever the viewer closes so every open starts completely uncluttered (0 px).
  useEffect(() => {
    if (!open) setStripOpen(false);
  }, [open]);

  useEffect(() => {
    setStatus(null);
  }, [shown?.id]);

  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), 2200);
    return () => clearTimeout(timer);
  }, [status]);

  const placed = shown && !item ? bodies.map((body) => (body.item.id === shown.id ? { ...body, active: true } : body)) : bodies;
  const bottomPad = Math.max(safeBottom - 4, 10);
  const topInset = safeTop + TOP_GAP + TOP_CONTROL_H + 14;
  const bottomInset = bottomPad + COMPOSER_PILL_H + 8 + ACTION_PILL_H + (stripOpen && hasSiblings ? 78 : 16);
  const viewerInsets = useMemo(() => ({ top: topInset, bottom: bottomInset, safeTop }), [topInset, bottomInset, safeTop]);
  const nativeScrollFeather = Boolean(shown && shown.kind !== "image" && shown.kind !== "video" && shown.kind !== "canvas" && shown.kind !== "url" && safeTop > 0);
  const featherH = safeTop + 14;

  const onPull = useCallback((d: DragEvent) => {
    if (d.phase === "start") {
      setPull(0);
      return;
    }
    if (d.phase === "end" || d.phase === "cancel") {
      setPull(null);
      if (d.dy > DISMISS_PULL) fileViewer.close();
      return;
    }
    setPull(d.dy > 0 ? d.dy : d.dy * 0.14);
  }, []);

  const dragging = pull !== null;
  const away = geo.viewportHeight + 24;
  const corner = dragging && pull > 2 ? Math.min(34, pull * 0.45) : 0;
  const flashStatus = useCallback((msg: string) => setStatus(msg), []);

  return (
    <col
      id="file-viewer-docked"
      role="dialog"
      label={shown?.title}
      fixed
      inset={0}
      y={open ? (pull ?? 0) : away}
      enter={{ y: away }}
      motion={dragging ? undefined : open ? SHEET_OPEN : SHEET_CLOSE}
      instant={dragging}
      raise={VIEWER_RAISE}
      fill={t.c.background}
      radius={corner}
      clip={corner}
      shadows={dragging ? [{ y: -4, blur: 28, color: alpha("#000000", 0.24) }] : undefined}
      hidden={gone}
      inert={!open}
      onPress={NOTHING}
      onContextMenu={shown ? (at) => onContextMenu(shown.id, at) : undefined}
    >
      {/* 1. Edge-to-edge full-screen content canvas (always rendered first so floating chrome sits over any WKWebView). */}
      <ViewerInsetsContext.Provider value={viewerInsets}>
        <col id="file-viewer-docked-body" grow={1} minW={0} minH={0} w="full" h="full" clip={0}>
          {placed
            .filter((body) => body.surface === DOCKED)
            .map((body) => (
              <ViewerBody key={body.item.id} {...body} />
            ))}
        </col>
      </ViewerInsetsContext.Provider>

      {/* 1b. Whisper-soft status-bar-only feather on native scrollable documents (never on photos or WebViews). */}
      {nativeScrollFeather ? (
        <box
          absolute={{ left: 0, top: 0, right: 0 }}
          h={featherH}
          raise={CHROME_RAISE - 1}
          inert
          gradient={{ angle: 180, stops: [[0, t.c.background], [0.45, alpha(t.c.background, 0.86)], [1, alpha(t.c.background, 0)]] }}
        />
      ) : null}

      {/* 2. Top floating Liquid Glass header row (no opaque bar). */}
      {shown ? (
        <FloatingTopHeader
          item={shown}
          safeTop={safeTop}
          viewportWidth={geo.viewportWidth}
          status={status}
          meta={meta}
          siblingCount={hasSiblings ? siblings.length : 0}
          siblingIndex={Math.max(0, siblingIndex)}
          stripOpen={stripOpen && hasSiblings}
          onToggleStrip={() => setStripOpen((v) => !v)}
          onPull={onPull}
          onClose={() => fileViewer.close()}
        />
      ) : null}

      {/* 3. Bottom floating Liquid Glass stack: on-demand filmstrip + contextual actions + live prompt composer. */}
      {shown && open ? (
        <col id="phone-viewer-bottom-stack" absolute={{ left: 0, right: 0, bottom: 0 }} pb={bottomPad} keyboard={{ lift: bottomPad }} raise={CHROME_RAISE}>
          {stripOpen && hasSiblings ? <FloatingFilmstrip item={shown} items={siblings} index={siblingIndex} /> : null}
          <FloatingActionRow item={shown} onStatus={flashStatus} />
          <ViewerComposer onSent={() => flashStatus("Sent to Stella")} />
        </col>
      ) : null}
    </col>
  );
}
