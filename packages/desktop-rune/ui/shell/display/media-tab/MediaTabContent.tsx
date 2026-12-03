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
import { revealInFolder, revealLabel } from "@/shared/lib/reveal-in-folder";
import { ViewerItemContext, useRegisterViewerActions } from "@/shell/workspace-stage/viewer-item-context";
import { Button, EmptyState, useRetainedSurfaceActive } from "../../../kit";
import { look, useTokens } from "../../../theme";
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
    const result = await window.desktop?.system?.saveFileAs?.(filePath, filenameOf(filePath));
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
  const canSave = Boolean(filePath && window.desktop?.system?.saveFileAs);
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

const IMAGE_ZOOM = 2;
const RASTER_BUCKET_PT = 128;
// Covers the default floating frame before its first layout; resizing/expanding asks for more.
const INITIAL_RASTER_PT = 768;
/** Pointer travel (points) past which a press on the image is a drag, not a click: the engine's click slop. */
const PRESS_SLOP = 4;

type Point = { x: number; y: number };
const ORIGIN: Point = { x: 0, y: 0 };

/**
 * Click to zoom the image to `IMAGE_ZOOM` around the point pressed, click again to fit; drag to pan while zoomed.
 * The pan is the image's offset from centre, kept to what keeps its edges outside the frame.
 */
function useImageZoom(resetKey: string) {
  const [zoomed, setZoomed] = useState(false);
  const [frameBucket, setFrameBucket] = useState(INITIAL_RASTER_PT);
  const [pan, setPan] = useState<Point>(ORIGIN);
  const [panning, setPanning] = useState(false);
  const frame = useRef({ w: 0, h: 0 });
  const shown = useRef({ w: 0, h: 0 });
  const pressAt = useRef<Point | null>(null);
  const panFrom = useRef<Point>(ORIGIN);
  const panNow = useRef<Point>(ORIGIN);

  useEffect(() => {
    setZoomed(false);
    setPan(ORIGIN);
    setPanning(false);
    panNow.current = ORIGIN;
  }, [resetKey]);

  const clamp = (p: Point): Point => {
    const maxX = Math.max(0, (shown.current.w * IMAGE_ZOOM - frame.current.w) / 2);
    const maxY = Math.max(0, (shown.current.h * IMAGE_ZOOM - frame.current.h) / 2);
    return { x: Math.max(-maxX, Math.min(maxX, p.x)), y: Math.max(-maxY, Math.min(maxY, p.y)) };
  };
  const moveTo = (p: Point) => {
    panNow.current = p;
    setPan(p);
  };

  const toggle = () => {
    if (zoomed) {
      setZoomed(false);
      moveTo(ORIGIN);
      return;
    }
    const at = pressAt.current;
    pressAt.current = null;
    const { w, h } = frame.current;
    moveTo(at ? clamp({ x: (w / 2 - at.x) * (IMAGE_ZOOM - 1), y: (h / 2 - at.y) * (IMAGE_ZOOM - 1) }) : ORIGIN);
    setZoomed(true);
  };

  /** Returns whether the gesture travelled far enough to be a drag. */
  const drag = (d: { phase: "start" | "move" | "end"; dx: number; dy: number; x: number; y: number }): boolean => {
    const moved = Math.abs(d.dx) > PRESS_SLOP || Math.abs(d.dy) > PRESS_SLOP;
    if (d.phase === "start") {
      pressAt.current = { x: d.x, y: d.y };
      panFrom.current = panNow.current;
      return false;
    }
    if (zoomed && moved) {
      if (!panning) setPanning(true);
      moveTo(clamp({ x: panFrom.current.x + d.dx, y: panFrom.current.y + d.dy }));
    }
    if (d.phase === "end") {
      setPanning(false);
      if (moved) pressAt.current = null;
    }
    return moved;
  };

  return {
    zoomed,
    pan,
    panning,
    toggle,
    drag,
    rasterPt: frameBucket * (zoomed ? IMAGE_ZOOM : 1),
    onFrameSize: (s: { w: number; h: number }) => {
      frame.current = s;
      if (s.w > 0 && s.h > 0) setFrameBucket(Math.ceil(Math.max(s.w, s.h) / RASTER_BUCKET_PT) * RASTER_BUCKET_PT);
    },
    onImageSize: (s: { w: number; h: number }) => (shown.current = s),
  };
}

function ImageView({ filePaths, prompt, onSwipe }: { filePaths: string[]; prompt?: string; onSwipe: (direction: "next" | "previous") => void }) {
  const t = useT();
  const tk = useTokens();
  const { files, error, missing, missingMessages } = useDisplayFileBlobs(filePaths, "Media preview requires the Electron host runtime.");
  // The viewer shows one image per item; a set's images are separate items it steps through.
  const active = files[0];
  const path = filePaths[0] ?? "";
  const zoom = useImageZoom(path);
  return (
    <col grow={1} minH={0} w="full" align="center">
      {active ? (
        <box
          id={`media-image-${path}`}
          role="img"
          label={prompt ?? filenameOf(path)}
          title={t("shell.display.media.zoom")}
          grow={1}
          minH={0}
          w="full"
          clip={6}
          center
          cursor={zoom.zoomed ? (zoom.panning ? "grabbing" : "grab") : "zoomIn"}
          onSize={zoom.onFrameSize}
          onPress={zoom.toggle}
          onDrag={(d) => {
            const zoomed = zoom.zoomed;
            if (!zoom.drag(d) || zoomed || d.phase !== "end" || Math.abs(d.dx) < 80 || Math.abs(d.dx) < Math.abs(d.dy)) return;
            onSwipe(d.dx < 0 ? "next" : "previous");
          }}
        >
          <image
            key={active.url}
            src={active.url}
            fit="contain"
            maxRasterPt={zoom.rasterPt}
            maxW="full"
            maxH="full"
            selfAlign="center"
            radius={6}
            onSize={zoom.onImageSize}
            scale={zoom.zoomed ? IMAGE_ZOOM : 1}
            x={zoom.pan.x}
            y={zoom.pan.y}
            motion={{ dur: 0.22 }}
            instant={zoom.panning}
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
  const { url, failure: loadFailure } = useMediaStream(filePath, "video");
  const [playFailure, onError] = usePlaybackFailure(url);
  const failure = loadFailure ?? playFailure;
  const id = `media-video-${filePath}`;
  usePauseWhenHidden(id);
  const remote = url && !url.startsWith("stella-media:") ? url : null;
  const saveAs = window.desktop?.system?.saveFileAs;
  return (
    <col grow={1} minH={0} w="full">
      {failure ? (
        <EmptyState motif="unavailable" title={t("shell.display.media.videoUnavailable")} body={failure} />
      ) : (
        <VideoPlayer
          id={id}
          src={remote ?? filePath}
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
          extra={[{ label: revealLabel(), run: () => revealInFolder(filePath) }]}
        />
      </col>
    </row>
  );
}

function TextView({ text }: { text: string }) {
  const tk = useTokens();
  return (
    <col grow={1} minH={0} w="full" scrollY py={14} px={4}>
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
  // A Drive file opens as `drive:<id>` and isn't one of this computer's generated items: Delete would do nothing there.
  const local = useContext(ViewerItemContext) === item.id;
  useViewerMediaActions(item, local ? remove : null);

  return (
    <col id={`media-tab-${item.id}`} grow={1} minH={0} w="full">
      <col grow={1} minH={0} pt={4} pr={10} pb={8} pl={10} align="center" justify="center">
        <MediaPreview asset={item.asset} prompt={item.prompt} onSwipe={step} />
      </col>
      {item.prompt ? (
        <col maxW={72 * 7} selfAlign="center" px={16} pb={8}>
          <HeroPrompt text={item.prompt} />
        </col>
      ) : null}
    </col>
  );
};
