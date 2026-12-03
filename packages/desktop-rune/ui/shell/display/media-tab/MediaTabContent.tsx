import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { MediaAsset } from "@stella/contracts/desktop/display-payload";
import { displayTabs } from "@/features/workspace-display/tab-store";
import { fileViewer } from "@/features/workspace-display/file-viewer-store";
import type { DisplayTabKind } from "@/features/workspace-display/types";
import { showSibling, useViewerSiblings } from "@/shell/workspace-stage/viewer-siblings";
import { removeGeneratedMediaItem } from "@/shell/display/payload-to-tab-spec";
import type { MediaTabItem } from "@/shell/display/media-tab/media-item";
import { useDisplayFileBlobs } from "@/shared/hooks/use-display-file-data";
import { useMediaStream } from "@/shared/hooks/use-media-stream-url";
import { copyImageBlob } from "@/shell/media-clipboard";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { useT } from "@/shared/i18n";
import { ViewerItemContext, useRegisterViewerActions } from "@/shell/workspace-stage/viewer-item-context";
import { Button, EmptyState, useImageZoom, ZOOM_GLIDE, useRetainedSurfaceActive } from "../../../kit";
import { look, useTokens } from "../../../theme";
import { onPhone, useViewerInsets } from "../../phone";
import { AudioPlayer, VideoPlayer } from "./MediaControls";

const filenameOf = (filePath: string): string => filePath.split(/[\\/]/).pop() ?? filePath;

const mediaKindOf = (item: MediaTabItem): DisplayTabKind => {
  switch (item.asset.kind) {
    case "image":
    case "video":
    case "audio":
      return item.asset.kind;
    default:
      return "media";
  }
};

const LONG_PROMPT_CHARS = 100;

function HeroPrompt({ text }: { text: string }) {
  const t = useTokens();
  const [expanded, setExpanded] = useState(false);
  const long = text.length > LONG_PROMPT_CHARS;
  return (
    <text
      {...look(11, 400)}
      color={t.c.textWeak}
      textAlign="center"
      maxLines={expanded ? undefined : 2}
      truncate={expanded ? undefined : true}
      title={long && !expanded ? text : undefined}
      onPress={long ? () => setExpanded((open) => !open) : undefined}
    >
      {text}
    </text>
  );
}

function MediaActions({ filePath, copyText, extra }: { filePath?: string; copyText?: string; extra?: { label: string; run: () => void }[] }) {
  const t = useTokens();
  const [message, setMessage] = useState<string | null>(null);
  const save = useCallback(async () => {
    if (!filePath) return;
    const result = await window.electronAPI?.system?.saveFileAs?.(filePath, filenameOf(filePath));
    if (!result || result.canceled) return;
    setMessage(result.ok ? "Saved" : (result.error ?? "Could not save"));
  }, [filePath]);
  const copy = useCallback(async () => {
    try {
      if (copyText != null) setMessage((await copyTextToClipboard(copyText)) ? "Copied" : "Could not copy");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not copy");
    }
  }, [copyText]);
  const canSave = Boolean(filePath && window.electronAPI?.system?.saveFileAs);
  const canCopy = copyText != null;
  if (!canSave && !canCopy && !extra?.length) return null;
  return (
    <row gap={6} align="center" wrap>
      {canSave ? <Button size="small" variant="secondary" onPress={() => void save()}>Save</Button> : null}
      {canCopy ? <Button size="small" variant="secondary" onPress={() => void copy()}>Copy</Button> : null}
      {extra?.map((action) => (
        <Button key={action.label} size="small" variant="secondary" onPress={action.run}>
          {action.label}
        </Button>
      ))}
      {message ? (
        <text {...look(11, 400)} color={t.c.textWeak} enter="fade">
          {message}
        </text>
      ) : null}
    </row>
  );
}

function ImageView({ filePaths, prompt, onSwipe }: { filePaths: string[]; prompt?: string; onSwipe: (direction: "next" | "previous") => void }) {
  const t = useT();
  const tk = useTokens();
  const insets = useViewerInsets();
  const phoneViewer = onPhone();
  const { files, error, missing, missingMessages } = useDisplayFileBlobs(filePaths, "Media preview requires the Electron host runtime.");
  // The viewer shows one image per item; a set's images are separate items it steps through.
  const zoom = useImageZoom(0);
  const zoomed = zoom.view.scale > 1;
  const handleDoublePress = useCallback((at: { x: number; y: number }) => zoom.toggle(at), [zoom]);
  const active = files[0];
  const path = filePaths[0] ?? "";
  const stageTop = phoneViewer ? insets.safeTop + 6 : 0;
  const stageBottom = phoneViewer ? insets.mediaBottom : 0;
  return (
    <col grow={1} minH={0} w="full" align="center" pt={stageTop} pb={stageBottom} layout={phoneViewer ? 0.24 : undefined}>
      {active ? (
        <box
          id={`media-image-${path}`}
          role="img"
          label={prompt ?? filenameOf(path)}
          title={t("shell.display.media.zoom")}
          grow={1}
          minH={0}
          w="full"
          clip={phoneViewer ? 0 : 6}
          center
          cursor={zoomed ? "grab" : "default"}
          onSize={zoom.onFrame}
          onDoublePress={handleDoublePress}
          onMagnify={zoom.onMagnify}
          onDrag={(d) => {
            if (zoom.onDrag(d) || d.phase !== "end" || Math.abs(d.dx) < 80 || Math.abs(d.dx) < Math.abs(d.dy)) return;
            onSwipe(d.dx < 0 ? "next" : "previous");
          }}
        >
          <image
            src={active.url}
            fit="contain"
            w={phoneViewer ? "full" : undefined}
            h={phoneViewer ? "full" : undefined}
            maxW="full"
            maxH="full"
            selfAlign="center"
            radius={phoneViewer ? 0 : 6}
            onSize={zoom.onImage}
            scale={zoom.view.scale}
            x={zoom.view.x}
            y={zoom.view.y}
            motion={ZOOM_GLIDE}
            instant={zoom.live}
          />
        </box>
      ) : missing[0] ? (
        <EmptyState motif="unavailable" title={t("shell.display.media.imageUnavailable")} body={missingMessages[0] ?? `${filenameOf(path)} was moved or deleted.`} />
      ) : error ? (
        <EmptyState motif="preview" title={t("shell.display.preview.failedTitle")} body={error} />
      ) : (
        <text {...look(12, 400)} color={tk.c.textWeak}>
          Loading…
        </text>
      )}
    </col>
  );
}

/** A video or audio whose surface is hidden stops playing, as the viewer pauses its media when it isn't shown. */
function usePauseWhenHidden(id: string) {
  const active = useRetainedSurfaceActive();
  useEffect(() => {
    if (!active) void stella.engine.media.pause(id).catch(() => {});
  }, [active, id]);
}

/** Why the engine couldn't play `url`, kept until the clip changes. */
function usePlaybackFailure(url: string | null) {
  const [failed, setFailed] = useState<{ url: string | null; message: string } | null>(null);
  const onError = useCallback((message: string) => setFailed({ url, message }), [url]);
  return [failed?.url === url ? failed.message : null, onError] as const;
}

function VideoView({ filePath }: { filePath: string }) {
  const t = useT();
  const insets = useViewerInsets();
  const phoneViewer = onPhone();
  const { url, failure: loadFailure } = useMediaStream(filePath, "video");
  const [playFailure, onError] = usePlaybackFailure(url);
  const failure = loadFailure ?? playFailure;
  const id = `media-video-${filePath}`;
  usePauseWhenHidden(id);
  const remote = url && !url.startsWith("stella-media:") ? url : null;
  const saveAs = window.electronAPI?.system?.saveFileAs;
  const stageTop = phoneViewer ? insets.safeTop + 6 : 0;
  const stageBottom = phoneViewer ? insets.mediaBottom : 0;
  return (
    <col grow={1} minH={0} w="full" gap={phoneViewer ? 0 : 10} pt={stageTop} pb={stageBottom} layout={phoneViewer ? 0.24 : undefined}>
      {failure ? (
        <EmptyState motif="unavailable" title={t("shell.display.media.videoUnavailable")} body={failure} />
      ) : (
        <VideoPlayer
          id={id}
          src={remote ?? filePath}
          frame={phoneViewer ? { grow: 1, minH: 0, w: "full" } : undefined}
          onFullSize={() => fileViewer.expand()}
          onMore={saveAs ? () => void saveAs(filePath, filenameOf(filePath)) : undefined}
          onError={onError}
        />
      )}
    </col>
  );
}

function AudioView({ filePath }: { filePath: string }) {
  const t = useT();
  const { url, failure: loadFailure } = useMediaStream(filePath, "audio file");
  const [playFailure, onError] = usePlaybackFailure(url);
  const failure = loadFailure ?? playFailure;
  const id = `media-audio-${filePath}`;
  usePauseWhenHidden(id);
  const remote = url && !url.startsWith("stella-media:") ? url : null;
  return (
    <col w="full" py={4} px={2}>
      {failure ? (
        <EmptyState motif="unavailable" size="compact" title={t("shell.display.media.audioUnavailable")} body={failure} />
      ) : url ? (
        <AudioPlayer key={url} id={id} src={remote ?? filePath} onError={onError} />
      ) : null}
    </col>
  );
}

function DownloadView({ filePath, label, variant }: { filePath: string; label: string; variant: "model3d" | "download" }) {
  const t = useT();
  const tk = useTokens();
  return (
    <row gap={12} py={14} px={4} align="start">
      <box w={48} h={48} radius={12} center fill={tk.c.surfaceBase} border={tk.c.borderWeak}>
        <text {...look(20, 500)} color={tk.c.textWeak}>
          {variant === "model3d" ? "◆" : "↓"}
        </text>
      </box>
      <col gap={6} minW={0} shrink>
        <text {...look(14, 600)} color={tk.c.textStrong}>
          {label}
        </text>
        <text {...look(11, 400)} color={tk.c.textWeak} truncate>
          {filenameOf(filePath)}
        </text>
        <MediaActions
          filePath={filePath}
          copyText={filePath}
          extra={[{ label: t("shell.display.media.revealInFinder"), run: () => window.electronAPI?.system?.showItemInFolder?.(filePath) }]}
        />
      </col>
    </row>
  );
}

function TextView({ text }: { text: string }) {
  const tk = useTokens();
  const insets = useViewerInsets();
  const phoneViewer = onPhone();
  return (
    <col grow={1} minH={0} w="full" scrollY pt={phoneViewer ? insets.top + 12 : 14} pb={phoneViewer ? insets.bottom + 20 : 14} px={phoneViewer ? 16 : 4}>
      <text {...look(13, 400, { lh: 1.55 })} color={tk.c.textBase} selectable>
        {text}
      </text>
    </col>
  );
}

function MediaPreview({ asset, prompt, onSwipe }: { asset: MediaAsset; prompt?: string; onSwipe: (direction: "next" | "previous") => void }) {
  switch (asset.kind) {
    case "image":
      return <ImageView filePaths={asset.filePaths} prompt={prompt} onSwipe={onSwipe} />;
    case "video":
      return <VideoView filePath={asset.filePath} />;
    case "audio":
      return <AudioView filePath={asset.filePath} />;
    case "model3d":
      return <DownloadView filePath={asset.filePath} label={asset.label ?? "3D model"} variant="model3d" />;
    case "download":
      return <DownloadView filePath={asset.filePath} label={asset.label} variant="download" />;
    case "text":
      return <TextView text={asset.text} />;
  }
}

const useViewerMediaActions = (item: MediaTabItem, onDelete: (() => void) | null) => {
  const imagePath = item.asset.kind === "image" ? (item.asset.filePaths[0] ?? null) : null;
  const { files } = useDisplayFileBlobs(imagePath ? [imagePath] : []);
  const blob = files[0]?.blob ?? null;
  const text = item.asset.kind === "text" ? item.asset.text : null;
  useRegisterViewerActions({
    ...(imagePath && blob
      ? { copyLabel: "Copy image", copy: () => copyImageBlob(blob) }
      : text !== null
        ? {
            copyLabel: "Copy text",
            copy: async () => {
              if (!(await copyTextToClipboard(text))) throw new Error("Couldn't copy");
            },
          }
        : {}),
    ...(onDelete ? { remove: onDelete } : {}),
  });
};

/**
 * One generated or opened image, video, sound, model or text, drawn in the file viewer. The viewer's header names
 * the file and holds its actions (share, download, copy, delete in More, expand), so the body is only the media.
 */
export const MediaTabContent = ({ item }: { item: MediaTabItem }) => {
  const { items, index } = useViewerSiblings(item.id, mediaKindOf(item));
  const neighbours = useMemo(() => (index === -1 ? { previous: null, next: null } : { previous: items[index - 1] ?? null, next: items[index + 1] ?? null }), [index, items]);
  const step = useCallback(
    (direction: "next" | "previous") => {
      const target = direction === "next" ? neighbours.next : neighbours.previous;
      if (target) showSibling(item.id, target);
    },
    [item.id, neighbours],
  );
  const remove = useCallback(() => {
    removeGeneratedMediaItem(item.id);
    displayTabs.closeTab(item.id);
    fileViewer.closeItem(item.id);
  }, [item.id]);
  // A Drive file opens as `drive:<id>` (or `drive:<owner>:<id>`) and isn't one of this computer's generated items:
  // Delete would do nothing there.
  const local = useContext(ViewerItemContext) === item.id;
  useViewerMediaActions(item, local ? remove : null);

  const edgeToEdge = onPhone() && item.asset.kind === "image";
  return (
    <col id={`media-tab-${item.id}`} grow={1} minH={0} w="full">
      <col grow={1} minH={0} pt={edgeToEdge ? 0 : 4} pr={edgeToEdge ? 0 : 10} pb={edgeToEdge ? 0 : 8} pl={edgeToEdge ? 0 : 10} align="center" justify="center">
        <MediaPreview asset={item.asset} prompt={item.prompt} onSwipe={step} />
      </col>
      {item.prompt && !edgeToEdge ? (
        <col maxW={72 * 7} selfAlign="center" px={16} pb={8}>
          <HeroPrompt text={item.prompt} />
        </col>
      ) : null}
    </col>
  );
};
