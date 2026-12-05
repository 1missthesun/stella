import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { MediaAsset } from "@stella/contracts/desktop/display-payload";
import { chatAttachmentDisplayName } from "@stella/contracts/chat-attachments";
import { displayTabs } from "@/features/workspace-display/tab-store";
import { fileViewer } from "@/features/workspace-display/file-viewer-store";
import type { DisplayTabKind } from "@/features/workspace-display/types";
import { showSibling, useViewerSiblings } from "@/shell/workspace-stage/viewer-siblings";
import { removeGeneratedMediaItem } from "@/shell/display/payload-to-tab-spec";
import type { MediaTabItem } from "@/shell/display/media-tab/media-item";
import { useDisplayFileBlobs } from "@/shared/hooks/use-display-file-data";
import { useMediaStream } from "@/shared/hooks/use-media-stream-url";
import { DisplayFileSourceContext } from "@/shared/hooks/display-file-source";
import { canSaveDriveFile, saveDriveFileAs } from "@/features/cloud/drive-save";
import { copyImageBlob } from "@/shell/media-clipboard";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { useT } from "@/shared/i18n";
import { revealInFolder, revealLabel } from "@/shared/lib/reveal-in-folder";
import { ViewerItemContext, useRegisterViewerActions } from "@/shell/workspace-stage/viewer-item-context";
import { Button, EmptyState, Icon, Icons, useImageZoom, withStroke, ZOOM_GLIDE, ZOOM_MAX, useRetainedSurfaceActive } from "../../../kit";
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

const RASTER_BUCKET_PT = 128;
// Covers the default floating frame before its first layout; resizing/expanding asks for more.
const INITIAL_RASTER_PT = 768;

const IMAGE_ZOOM = 2;
/** Pointer travel (points) past which a press on the image is a drag, not a click: the engine's click slop. */
const PRESS_SLOP = 4;

type Point = { x: number; y: number };
const ORIGIN: Point = { x: 0, y: 0 };

/**
 * Click to zoom the image to `IMAGE_ZOOM` around the point pressed, click again to fit; drag to pan while zoomed.
 * The pan is the image's offset from centre, kept to what keeps its edges outside the frame.
 */
function useClickZoom(resetKey: string) {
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
  const insets = useViewerInsets();
  const phoneViewer = onPhone();
  const { files, error, missing, missingMessages } = useDisplayFileBlobs(filePaths, "Media preview requires the Electron host runtime.");
  // The viewer shows one image per item; a set's images are separate items it steps through.
  const active = files[0];
  const path = filePaths[0] ?? "";
  const stageTop = phoneViewer ? insets.safeTop + 6 : 0;
  const stageBottom = phoneViewer ? insets.mediaBottom : 0;
  return (
    <col grow={1} minH={0} w="full" align="center" pt={stageTop} pb={stageBottom} layout={phoneViewer ? 0.24 : undefined}>
      {active ? (
        phoneViewer ? (
          <PhoneImageFrame url={active.url} mimeType={active.mimeType} path={path} label={prompt ?? filenameOf(path)} onSwipe={onSwipe} />
        ) : (
          <DesktopImageFrame url={active.url} path={path} label={prompt ?? filenameOf(path)} onSwipe={onSwipe} />
        )
      ) : missing[0] ? (
        <EmptyState motif="unavailable" title={t("shell.display.media.imageUnavailable")} body={missingMessages[0] ?? `${filenameOf(path)} was moved or deleted.`} />
      ) : error ? (
        <EmptyState motif="preview" title={t("shell.display.preview.failedTitle")} body={error} />
      ) : phoneViewer ? (
        <ImageArriving />
      ) : (
        <text {...look(12, 400)} color={tk.c.textWeak}>
          Loading…
        </text>
      )}
    </col>
  );
}

/** The phone viewer's picture while its bytes are on the way: a spinner in the middle of the stage, never an empty screen. */
function ImageArriving() {
  const t = useT();
  const tk = useTokens();
  return (
    <col grow={1} w="full" center gap={10} role="status" label={t("common.loading")}>
      <Icon icon={withStroke(Icons.stella.LoaderCircle, 2)} size={22} color={tk.c.textWeak} spin={0.8} />
      <text {...look(13, 450)} color={tk.c.textWeak}>
        {t("common.loading")}
      </text>
    </col>
  );
}

/** Formats whose size the host reads from the header: no size means the bytes aren't a picture of that kind. */
const SIZED_IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/iu;

/**
 * Where the phone viewer's picture is: its bytes on the way to the engine, there, or not to be had.
 * The `<image>` that draws it mounts only once they are there: one laid out before they arrive is
 * never asked to decode on binaries up to 1.1.2 (its layout doesn't change when they land), so it
 * stayed an empty black stage.
 */
type Arrival = { url: string; attempt: number; state: "arriving" | "here" | "failed" | "unreadable" };

/** The desktop's picture (master): click to zoom around the point, click again to fit, drag to pan. */
function DesktopImageFrame({ url, path, label, onSwipe }: { url: string; path: string; label: string; onSwipe: (direction: "next" | "previous") => void }) {
  const t = useT();
  const zoom = useClickZoom(path);
  return (
    <box
      id={`media-image-${path}`}
      role="img"
      label={label}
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
        key={url}
        src={url}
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
  );
}

/** The phone's picture: pinch and double-tap zoom (kit `useImageZoom`), edge to edge. */
function PhoneImageFrame({ url, mimeType, path, label, onSwipe }: { url: string; mimeType: string; path: string; label: string; onSwipe: (direction: "next" | "previous") => void }) {
  const t = useT();
  const zoom = useImageZoom(path);
  const [arrival, setArrival] = useState<Arrival>({ url, attempt: 0, state: "arriving" });
  const shown: Arrival = arrival.url === url ? arrival : { url, attempt: 0, state: "arriving" };
  const onBytes = useCallback(
    (e: { w: number; h: number }) =>
      setArrival((was) => {
        const attempt = was.url === url ? was.attempt : 0;
        // A PNG, JPEG, GIF or WebP whose header gives no size isn't one the engine can draw either.
        const unreadable = !(e.w > 0 && e.h > 0) && SIZED_IMAGE_TYPES.test(mimeType);
        return { url, attempt, state: unreadable ? "unreadable" : "here" };
      }),
    [mimeType, url],
  );
  const onFailed = useCallback(() => setArrival((was) => ({ url, attempt: was.url === url ? was.attempt : 0, state: "failed" })), [url]);
  const retry = useCallback(() => setArrival((was) => ({ url, attempt: (was.url === url ? was.attempt : 0) + 1, state: "arriving" })), [url]);
  const zoomed = zoom.view.scale > 1;
  const handleDoublePress = useCallback((at: { x: number; y: number }) => zoom.toggle(at), [zoom]);
  // The picture is decoded at the frame's size (in 128 pt steps), and at the deepest zoom's once zoomed,
  // rather than at its full resolution.
  const [frameBucket, setFrameBucket] = useState(INITIAL_RASTER_PT);
  const onFrame = (s: { w: number; h: number }) => {
    zoom.onFrame(s);
    if (s.w > 0 && s.h > 0) setFrameBucket(Math.ceil(Math.max(s.w, s.h) / RASTER_BUCKET_PT) * RASTER_BUCKET_PT);
  };
  return (
    <box
      id={`media-image-${path}`}
      role="img"
      label={label}
      title={t("shell.display.media.zoom")}
      grow={1}
      minH={0}
      w="full"
      clip={0}
      center
      cursor={zoomed ? "grab" : "default"}
      onSize={onFrame}
      onDoublePress={handleDoublePress}
      onMagnify={zoom.onMagnify}
      onDrag={(d) => {
        if (zoom.onDrag(d) || d.phase !== "end" || Math.abs(d.dx) < 80 || Math.abs(d.dx) < Math.abs(d.dy)) return;
        onSwipe(d.dx < 0 ? "next" : "previous");
      }}
    >
      {/* Brings the bytes over without drawing them, and keeps holding them while the picture
          shows, so the picture always mounts with its bytes already in. */}
      {shown.state === "arriving" || shown.state === "here" ? (
        <image key={`${url}#${shown.attempt}`} src={url} w={0} h={0} onLoad={onBytes} onError={onFailed} />
      ) : null}
      {shown.state === "arriving" ? (
        <ImageArriving />
      ) : shown.state === "failed" ? (
        <EmptyState
          motif="unavailable"
          title={t("shell.display.media.imageUnavailable")}
          body={t("shell.display.preview.failedBody")}
          action={{ label: t("common.tryAgain"), onClick: retry }}
        />
      ) : shown.state === "unreadable" ? (
        // The bytes arrived but aren't a picture the engine can read; fetching them again won't help.
        <EmptyState motif="unavailable" title={t("shell.display.media.imageUnavailable")} />
      ) : (
      <image
        key={url}
        src={url}
        fit="contain"
        maxRasterPt={frameBucket * (zoomed ? ZOOM_MAX : 1)}
        w="full"
        h="full"
        maxW="full"
        maxH="full"
        selfAlign="center"
        radius={0}
        onSize={zoom.onImage}
        scale={zoom.view.scale}
        x={zoom.view.x}
        y={zoom.view.y}
        motion={ZOOM_GLIDE}
        instant={zoom.live}
      />
      )}
    </box>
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
  // A Drive video (opened through CloudFileSource) is saved from the Drive; a computer's is copied.
  const source = useContext(DisplayFileSourceContext);
  const drivePath = source?.drivePath ?? null;
  const copyAs = window.desktop?.system?.saveFileAs;
  const saveAs = drivePath
    ? canSaveDriveFile()
      ? () => void saveDriveFileAs(drivePath, source?.driveOwner, filenameOf(filePath)).catch(() => undefined)
      : undefined
    : copyAs
      ? () => void copyAs(filePath, filenameOf(filePath))
      : undefined;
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
          onMore={saveAs}
          onError={onError}
        />
      )}
    </col>
  );
}

/** What the system's media controls show for a clip: its name as the person gave it (a chat upload's stored name drops its hash prefix), without the extension. */
const audioTitleOf = (filePath: string): string => {
  const name = chatAttachmentDisplayName(filePath.replace(/\\/gu, "/"));
  return name.replace(/\.[^.]+$/u, "") || name;
};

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
        <AudioPlayer key={url} id={id} src={remote ?? filePath} onError={onError} nowPlaying={{ title: audioTitleOf(filePath) }} />
      ) : null}
    </col>
  );
}

/**
 * A file with no preview. The header names it and holds Download, Copy path and the rest; the body says what
 * it is, and a file on this computer can be shown in its folder. A Drive file's path isn't on this computer.
 */
function DownloadView({ filePath, label, variant }: { filePath: string; label: string; variant: "model3d" | "download" }) {
  const tk = useTokens();
  const onComputer = !useContext(DisplayFileSourceContext)?.drivePath;
  return (
    <row gap={12} py={14} px={4} align="center">
      <box w={48} h={48} radius={12} center fill={tk.c.surfaceBase} border={tk.c.borderWeak}>
        <text {...look(20, 500)} color={tk.c.textWeak}>
          {variant === "model3d" ? "◆" : "↓"}
        </text>
      </box>
      <col gap={6} minW={0} shrink>
        {label !== filenameOf(filePath) ? (
          <text {...look(14, 600)} color={tk.c.textStrong}>
            {label}
          </text>
        ) : null}
        {onComputer ? (
          <row>
            <Button size="small" variant="secondary" onPress={() => revealInFolder(filePath)}>
              {revealLabel()}
            </Button>
          </row>
        ) : null}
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
  // The viewer's own id steps through the strip: a Drive file's is `drive:<id>` (or `drive:<owner>:<id>`).
  const viewerItemId = useContext(ViewerItemContext);
  const navId = viewerItemId ?? item.id;
  const { items, index } = useViewerSiblings(navId, mediaKindOf(item));
  const neighbours = useMemo(() => (index === -1 ? { previous: null, next: null } : { previous: items[index - 1] ?? null, next: items[index + 1] ?? null }), [index, items]);
  const step = useCallback(
    (direction: "next" | "previous") => {
      const target = direction === "next" ? neighbours.next : neighbours.previous;
      if (target) showSibling(navId, target);
    },
    [navId, neighbours],
  );
  const remove = useCallback(() => {
    removeGeneratedMediaItem(item.id);
    displayTabs.closeTab(item.id);
    fileViewer.closeItem(item.id);
  }, [item.id]);
  // A Drive file opens as `drive:<id>` (or `drive:<owner>:<id>`) and isn't one of this computer's generated items:
  // Delete would do nothing there.
  const local = viewerItemId === item.id;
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
