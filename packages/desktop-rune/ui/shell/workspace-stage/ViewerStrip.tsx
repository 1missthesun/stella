import { useEffect, useLayoutEffect, useMemo } from "react";
import type { FileEntry } from "@/features/workspace-display/files-index";
import type { DisplayTab } from "@/features/workspace-display/types";
import { formatTimestampHeader } from "@/features/chat/lib/message-time-labels";
import { translateNow, useLocale, useT } from "@/shared/i18n";
import { fileMenu } from "@/platform/context-menu";
import { showSibling, useViewerSiblings, type StripEntry, type StripSet } from "@/shell/workspace-stage/viewer-siblings";
import { DisplayTabIcon } from "../../features/workspace-display/icons";
import { Icon, Icons } from "../../kit";
import { mixOklch, derive, useTokens, type Tokens } from "../../theme";
import { addContextMenu } from "../../platform/context-menu/context-menu";
import { registerSiblingNav } from "./sibling-nav";
import { FLUSH_SET_GAP, FlushSheetEdge, FlushTileMarks, flushCorners, flushRadius, shortWhen, type Corners } from "./flush-cuts";
import { deferStripThumbnails, pngAspect, useDriveStripThumbnail, useLocalThumbnailRevision, useStripThumbnail } from "./strip-thumbnails";

const stripLook = (t: Tokens) =>
  derive(t, "viewer-strip", (t) => ({
    item: mixOklch(t.c.foreground, 6, "transparent"),
    empty: mixOklch(t.c.foreground, 8, "transparent"),
  }));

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

const itemId = (entry: FileEntry) => `viewer-strip-item-${entry.id}`;

function ThumbImage({ url, revision }: { url: string | null; revision?: string }) {
  const l = stripLook(useTokens());
  return url ? <image src={url} localThumbnailRevision={revision} fit="cover" w="full" h="full" /> : <box w="full" h="full" fill={l.empty} />;
}

function LocalPhotoThumb({ path }: { path: string }) {
  const revision = useLocalThumbnailRevision(path);
  return <ThumbImage url={revision === undefined ? null : path} revision={revision ?? undefined} />;
}

function Thumb({ source, visible }: { source: ThumbSource; visible: boolean }) {
  const local = useStripThumbnail(source.kind, source.filePath, !source.drivePath);
  const drive = useDriveStripThumbnail(source.kind, source.drivePath ?? "", Boolean(source.drivePath));
  if (!source.drivePath && source.kind === "image" && /\.(?:jpe?g|png)$/i.test(source.filePath)) {
    // The docked viewer keeps its hidden strip laid out for a fast return. Drop only this
    // live binding while hidden so reopening checks the current revision even during the grace.
    return visible ? <LocalPhotoThumb key={source.filePath} path={source.filePath} /> : <ThumbImage url={null} />;
  }
  return <ThumbImage url={source.drivePath ? drive : local} />;
}

/** desktop-ui crops a page thumbnail to its top square. */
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

/** desktop-ui's `useNearView` keeps off-screen items from making thumbnails; here, the items near the current one. */
const NEAR_ITEMS = 16;

function StripItem({ entry, current, fromId, tooltip, size, near, corners, cut, vertical, visible }: { entry: FileEntry; current: boolean; fromId: string; tooltip: string; size: number; near: boolean; corners: Corners; cut: boolean; vertical: boolean; visible: boolean }) {
  const t = useTokens();
  const l = stripLook(t);
  const source = thumbSourceOf(entry);
  const drivePath = entry.payload.cloudDrivePath ?? null;
  const ext = source && source.kind !== "pdf" ? null : extensionOf(entry);
  return (
    <box
      id={itemId(entry)}
      role="button"
      label={entry.title}
      title={tooltip}
      selected={current}
      focusable
      w={size}
      h={size}
      shrink={false}
      center
      fill={l.item}
      clip={0}
      opacity={current ? 1 : 0.88}
      hoverFill={l.item}
      focusRing={{ width: 2, offset: -2, color: t.c.ring, radius: 2 }}
      motion={{ dur: 0.12 }}
      onPress={current ? undefined : () => showSibling(fromId, entry)}
      onContextMenu={(at) => addContextMenu(at, async () => {
        const open = () => showSibling(fromId, entry);
        const path = drivePath ? null : (source?.filePath ?? entry.filePath);
        if (!path) return [[{ label: translateNow("contextMenu.open"), run: open }]];
        return await fileMenu(path, { open, image: source?.kind === "image" })();
      }, { claims: ["image"] })}
    >
      {source && source.kind !== "pdf" ? (
        near ? <Thumb source={source} visible={visible} /> : <box w="full" h="full" fill={l.empty} />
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
      {source?.kind === "pdf" && near ? <PageThumb source={source} size={size} /> : null}
      {source?.kind === "video" ? (
        <box absolute={{ right: 3, bottom: 3 }} w={15} h={15} radius={8} center fill="#0000008c">
          <Icon icon={Icons.stella.Play} size={9} color="#ffffff" />
        </box>
      ) : null}
      <FlushTileMarks t={t} current={current} corners={corners} cut={cut} vertical={vertical} />
    </box>
  );
}

/** ⇧← / ⇧→: the first item of the current set (going back) or of the neighbouring set. */
const setJumpTarget = (items: readonly StripEntry[], sets: readonly StripSet[], set: StripSet | null, index: number, backwards: boolean): StripEntry | null => {
  if (!set) return null;
  if (backwards && index !== set.start) return items[set.start] ?? null;
  const at = sets.indexOf(set);
  const neighbour = sets[backwards ? at - 1 : at + 1];
  return neighbour ? (items[neighbour.start] ?? null) : null;
};

/** desktop-ui's `ViewerStrip`: everything of this kind in the chat, grouped by when it arrived; along the bottom, or up the left side when wide. */
export function ViewerStrip({ item, vertical, visible }: { item: DisplayTab; vertical: boolean; visible: boolean }) {
  const t = useT();
  const tk = useTokens();
  const locale = useLocale();
  const { items, index, sets, set } = useViewerSiblings(item.id, item.kind);
  const show = index !== -1 && items.length > 1;
  const grouped = sets.length > 1;
  const size = vertical ? 52 : 44;

  useLayoutEffect(() => {
    deferStripThumbnails();
  }, [item.id]);

  const nav = useMemo(() => {
    if (!show) return null;
    const previous = items[index - 1];
    const next = items[index + 1];
    return {
      canPrevious: Boolean(previous),
      canNext: Boolean(next),
      previous: () => previous && showSibling(item.id, previous),
      next: () => next && showSibling(item.id, next),
      previousLabel: "Previous",
      nextLabel: "Next",
      sets: grouped,
    };
  }, [grouped, index, item.id, items, show]);

  useEffect(
    () =>
      registerSiblingNav(item.id, nav, {
        jump: (backwards) => {
          const target = setJumpTarget(items, sets, set, index, backwards);
          if (!target) return false;
          showSibling(item.id, target);
          return true;
        },
      }),
    [index, item.id, items, nav, set, sets],
  );

  // Reveal the open item once: when it opens, when another takes its place, and when the strip turns.
  // Keyed by the tile, not the entry: every chat event and file-index change rebuilds the entries, and
  // revealing again on each would halt the user's scrolling and pull the strip back to the open item.
  const currentTile = show ? itemId(items[index]!) : null;
  useEffect(() => {
    if (currentTile) void stella.engine.scroll.intoView(currentTile).catch(() => {});
  }, [currentTile, vertical]);

  if (!show) return null;

  const tooltipFor = (entry: StripEntry, run: StripSet, at: number) => {
    const count = run.end - run.start;
    const parts = [
      run.from === "user" ? t("shell.display.viewerStrip.fromYou") : run.from === "stella" ? t("shell.display.viewerStrip.fromStella") : null,
      formatTimestampHeader(run.at, locale),
      count > 1 ? t("shell.display.viewerStrip.position", { index: at - run.start + 1, count }) : null,
    ].filter(Boolean);
    return grouped || count > 1 ? `${entry.title}\n${parts.join(" · ")}` : entry.title;
  };

  const radius = flushRadius(size);
  const caption = grouped && set ? shortWhen(set.at, locale) : null;
  const Outer = vertical ? "col" : "row";
  const List = vertical ? "col" : "row";
  const Sheet = vertical ? "col" : "row";
  return (
    <Outer
      id="viewer-strip"
      role="navigation"
      label="Everything in this chat"
      justify="center"
      align="center"
      gap={vertical ? 4 : 6}
      shrink={false}
      minW={0}
      minH={0}
      pt={vertical ? 10 : 2}
      pr={vertical ? 2 : 10}
      pb={vertical ? 10 : 8}
      pl={10}
    >
      <List
        id="viewer-strip-list"
        role="list"
        align="center"
        gap={FLUSH_SET_GAP}
        minW={0}
        minH={0}
        maxW={vertical ? undefined : "100%"}
        maxH={vertical ? "100%" : undefined}
        pad={5}
        scrollX={!vertical}
        scrollY={vertical}
        // Items joining or leaving (older history loading, a view opened from far back) land at once.
        // On the viewer frame's spring, scroll anchoring would move the offset at once while the tiles
        // slid from their old places: the whole strip lurched a tile's height and crept back each time.
        instant
      >
        {sets.map((run) => {
          const count = run.end - run.start;
          return (
            <Sheet key={run.key} role="group" label={shortWhen(run.at, locale)} shrink={false} radius={radius} clip={radius}>
              {items.slice(run.start, run.end).map((entry, offset) => (
                <StripItem
                  key={entry.id}
                  entry={entry}
                  current={entry.id === item.id}
                  fromId={item.id}
                  tooltip={tooltipFor(entry, run, run.start + offset)}
                  size={size}
                  near={Math.abs(run.start + offset - index) <= NEAR_ITEMS}
                  corners={flushCorners(radius, offset, count, vertical)}
                  cut={offset > 0}
                  vertical={vertical}
                  visible={visible}
                />
              ))}
              <FlushSheetEdge t={tk} radius={radius} />
            </Sheet>
          );
        })}
      </List>
      {caption ? (
        <row id="viewer-strip-when" shrink={false} minW={vertical ? undefined : 52} justify={vertical ? "center" : "start"} inert>
          <text size={10} weight={500} lineHeight={12} color={tk.c.textWeak} nowrap>
            {caption}
          </text>
        </row>
      ) : null}
    </Outer>
  );
}
