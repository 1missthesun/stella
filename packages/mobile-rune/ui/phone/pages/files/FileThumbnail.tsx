import { memo, useEffect, useMemo, useState } from "react";
import { Icon } from "../../../../../desktop-rune/ui/kit";
import { alpha } from "../../../../../desktop-rune/ui/theme";
import { glyph } from "../../icons";
import { rt, useRn } from "../../kit";
import type { ThumbnailKind } from "./model";
import { TextThumbnail } from "./TextThumbnail";
import { useFileThumbnail, useThumbnailFade } from "./thumbnails";

// packages/mobile's files/FileThumbnail: a picture or a video's poster fills its frame (a video
// with a play badge), a recording shows its waveform, and a document is a white sheet rising from
// the frame's bottom (a slide deck's sheet sits whole in the middle), showing its opening text, its
// first page (Quick Look's picture of a PDF or Office file, where RN renders one in a WKWebView or
// as a PDF image), its page preview, or its extension; anything without a picture shows its
// extension.

const SLIDES = new Set(["ppt", "pptx"]);
const SLIDE_ASPECT = 9 / 16;
const PAGE_INK = "#8b8c92";
/** The hairline round a picture's thumbnail, points: the kit's Hairline weight. */
const THUMB_EDGE = 0.5;
/** RN's Wave: 26 bars on a tile, 9 in a row, at a third and a half of the frame's height. */
const BARS = { tile: 26, row: 9 } as const;

export type FileThumbnailSize = "tile" | "row";

export const frameFill = (text: string, dark: boolean) => alpha(text, dark ? 0.085 : 0.05);

function Extension({ extension, row, onPage = false }: { extension: string; row: boolean; onPage?: boolean }) {
  const c = useRn();
  return (
    <box w="full" h="full" center>
      <text {...(row ? rt(9.5, 700, -0.2) : rt(22, 700, -0.6))} color={onPage ? PAGE_INK : c.textMuted} maxLines={1}>
        {extension.slice(0, 4).toUpperCase()}
      </text>
    </box>
  );
}

export const FileThumbnail = memo(function FileThumbnail({ kind, drivePath, version, extension, size, width, height, wanted }: { kind: ThumbnailKind; drivePath: string | null; version: number; extension: string; size: FileThumbnailSize; width: number; height: number; wanted: boolean }) {
  const c = useRn();
  const row = size === "row";
  const state = useFileThumbnail(kind, drivePath ?? "", version, extension, wanted);
  const thumbnail = state.status === "ready" ? state.thumbnail : null;
  const fade = useThumbnailFade(state.status === "ready");
  // Cache settled document/audio thumbnails as a single rasterized surface once loaded and any
  // fade-in has landed, so scrolling past text/PDF/CSV tiles composites one quad with 0 layer passes.
  const canCache = kind !== "image" && kind !== "video" && state.status !== "pending";
  const [settled, setSettled] = useState(() => canCache && !fade);
  useEffect(() => {
    if (!canCache) {
      setSettled(false);
      return;
    }
    if (!fade) {
      setSettled(true);
      return;
    }
    const timer = setTimeout(() => setSettled(true), 200);
    return () => clearTimeout(timer);
  }, [canCache, fade]);
  const radius = row ? 10 : 18;
  const fill = frameFill(c.text, c.dark);

  if (kind === "audio") {
    return (
      <box w={width} h={height} radius={radius} clip={radius} fill={fill} shrink={false} cache={settled}>
        {thumbnail?.kind === "audio" ? <Wave peaks={thumbnail.peaks} color={c.text} count={row ? BARS.row : BARS.tile} height={height * (row ? 0.5 : 0.34)} fade={fade} /> : state.status === "none" ? <Extension extension={extension} row={row} /> : null}
      </box>
    );
  }

  if (kind === "image" || kind === "video") {
    const still = thumbnail?.kind === "image" ? thumbnail : null;
    return (
      <box w={width} h={height} radius={radius} clip={radius} fill={fill} shrink={false}>
        {still ? <image src={still.path} w={width} h={height} fit="cover" enter={fade} /> : state.status === "none" ? <Extension extension={extension} row={row} /> : null}
        {/* A hairline over the picture's edge, so a white picture keeps its shape on the white page
            (and a black one on the dark page). Only over a picture: the empty frame is its own fill. */}
        {still ? <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} radius={radius} border={c.border} borderWidth={THUMB_EDGE} inert enter={fade} /> : null}
        {kind === "video" && still ? (
          <box absolute={{ left: row ? 4 : 10, bottom: row ? 4 : 10 }} w={row ? 18 : 28} h={row ? 18 : 28} radius={row ? 9 : 14} center fill="rgba(0,0,0,0.5)">
            <Icon icon={glyph("play")} size={row ? 9 : 13} color="#ffffff" />
          </box>
        ) : null}
      </box>
    );
  }

  const inset = row ? 7 : Math.round(width * 0.1);
  const pageWidth = width - inset * 2;
  const slide = SLIDES.has(extension);
  const still = thumbnail?.kind === "image" ? thumbnail : null;
  const text = thumbnail?.kind === "text" ? thumbnail.text : null;
  const blank = kind === "none" || kind === "document" || state.status === "none";
  const sheetWidth = slide && !row ? width - inset : pageWidth;
  const sheetHeight = slide ? sheetWidth * SLIDE_ASPECT : height - (row ? 12 : inset);
  const shadow = row ? { x: 0, y: 4, blur: 4, color: "rgba(0,0,0,0.06)" } : { x: 0, y: 4, blur: 10, color: c.dark ? "rgba(0,0,0,0.4)" : "rgba(0,0,0,0.1)" };
  const corners: [number, number, number, number] = slide ? [6, 6, 6, 6] : row ? [4, 4, 4, 4] : [8, 8, 0, 0];
  return (
    <box w={width} h={height} radius={radius} clip={radius} fill={fill} shrink={false} cache={settled}>
      <col absolute={{ left: (width - sheetWidth) / 2, top: slide ? (height - sheetHeight) / 2 : row ? 6 : inset }} w={sheetWidth} h={sheetHeight} corners={corners} fill="#ffffff" shadows={[shadow]}>
        <col w="full" h="full" corners={corners} clip={corners[0]}>
          {text !== null ? (
            <TextThumbnail text={text} extension={extension} width={pageWidth} />
          ) : still ? (
            still.page ? (
              // The page across the sheet from its top, as RN draws a PDF's or document's first page.
              <image src={still.path} w={sheetWidth} h={Math.max(sheetHeight, sheetWidth / still.page)} fit="stretch" enter={fade} />
            ) : (
              <image src={still.path} w={sheetWidth} h={sheetHeight} fit="cover" enter={fade} />
            )
          ) : blank ? (
            <Extension extension={extension} row={row} onPage />
          ) : null}
        </col>
      </col>
    </box>
  );
});

/** RN's Wave: the recording's loudest moments in `count` bars, 2.5 wide and 2 apart, centred. */
function Wave({ peaks, color, count, height, fade }: { peaks: readonly number[]; color: string; count: number; height: number; fade?: { opacity: number; dur: number } }) {
  const bars = useMemo(() => {
    const span = peaks.length / count;
    const values = Array.from({ length: count }, (_, index) => {
      const from = Math.floor(index * span);
      return Math.max(0, ...peaks.slice(from, Math.max(from + 1, Math.floor((index + 1) * span))));
    });
    const loudest = Math.max(...values, 0.0001);
    return values.map((value) => Math.max(0.07, value / loudest));
  }, [count, peaks]);
  return (
    <row w="full" h="full" align="center" justify="center" gap={2} enter={fade}>
      {bars.map((bar, index) => (
        <box key={index} w={2.5} h={Math.max(2, bar * height)} radius={1.25} fill={color} shrink={false} />
      ))}
    </row>
  );
}
