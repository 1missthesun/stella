// A `view` tool View as a tile in its reply's media row, the size of the images, videos and pages
// beside it: a still of the view's first screen with its title under it, opening the whole view.
// The still is the view's own tree, laid out at a narrow card's size and scaled down: the tile runs
// the view only until its first screen settles, keeps that tree, and lets the run go, so a chat
// full of views costs what a chat full of pictures does. Views written inside a reply (```view
// blocks, InlineView.tsx) stay live in the bubble.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ViewChild } from "@stella/views/protocol";
import type { ViewRelease } from "@stella/views/session";
import { useT } from "@/shared/i18n";
import { Icon, Icons, useRetainedSurfaceActive, useSurfaceCovered, withStroke } from "../kit";
import { EVIDENCE_TILE_WIDTH } from "@stella/contracts/chat-evidence";
import { derive, fontSize, mixOklch, radius, useTokens } from "../theme";
import { MEDIA_TILE_HEIGHT } from "../chat/evidence/MediaTile";
import { useChatRowVisible } from "../chat/row-visibility";
import { ViewRoot } from "./ViewRenderer";

/** The tile is a page tile's size, so it sits in the reply's media row like one. */
export const VIEW_TILE_W = EVIDENCE_TILE_WIDTH.page;
/** The still is a 400-wide card's first screen, at 16pt padding, scaled to the tile. */
const DESIGN_W = 400;
const DESIGN_H = (DESIGN_W * MEDIA_TILE_HEIGHT) / VIEW_TILE_W;
const DESIGN_PAD = 16;
const SCALE = VIEW_TILE_W / DESIGN_W;
/** After a run's first tree, how long its later trees (data arriving, a first animation) still count. */
const SETTLE_MS = 900;
const STILLS_MAX = 96;
const NOOP = () => undefined;

/** Each view's still by version and theme: a card that scrolls back in draws it without a run. */
const stills = new Map<string, ViewChild>();
function keepStill(key: string, tree: ViewChild): void {
  stills.delete(key);
  stills.set(key, tree);
  if (stills.size > STILLS_MAX) stills.delete(stills.keys().next().value!);
}

export const ViewPreviewCard = memo(function ViewPreviewCard({ filePath, title, version, onOpen }: { filePath: string; title: string; version: number; onOpen: () => void }) {
  const t = useT();
  const tk = useTokens();
  const views = globalThis.stella.views;
  const key = `${filePath}\n${version}\n${tk.dark ? "dark" : "light"}`;
  const [still, setStill] = useState<ViewChild | null>(() => stills.get(key) ?? null);
  const [settled, setSettled] = useState(() => stills.has(key));
  const [failed, setFailed] = useState(false);
  const theme = useMemo(() => ({ dark: tk.dark, accent: tk.c.interactive, platform: "desktop" as const }), [tk]);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  // Only a card on screen runs its view to take the still.
  const active = useRetainedSurfaceActive();
  const covered = useSurfaceCovered();
  const inViewport = useChatRowVisible();
  const onScreen = active && !covered && inViewport;
  const kept = stills.get(key) ?? null;
  useEffect(() => {
    const next = stills.get(key) ?? null;
    setStill(next);
    setSettled(next !== null);
    setFailed(false);
  }, [key]);
  useEffect(() => {
    if (!views || kept || !onScreen) return;
    let firstAt: number | null = null;
    let last: ViewChild | null = null;
    let release: ViewRelease | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      timer = null;
      if (last) {
        keepStill(key, last);
        setSettled(true);
      }
      release?.();
      release = null;
    };
    // A run another surface already shows (the open panel) keeps that surface's room.
    const running = Boolean(views.snapshot(filePath)?.tree);
    release = views.subscribe(filePath, themeRef.current, (snapshot) => {
      if (!snapshot.tree) {
        if (snapshot.problem) setFailed(true);
        return;
      }
      last = snapshot.tree;
      setStill(snapshot.tree);
      if (firstAt === null) {
        firstAt = Date.now();
        timer = setTimeout(finish, SETTLE_MS);
      }
    });
    if (!running) views.viewport(filePath, DESIGN_W - DESIGN_PAD * 2, DESIGN_H - DESIGN_PAD * 2);
    return () => {
      if (timer) clearTimeout(timer);
      release?.();
    };
  }, [views, filePath, key, kept, onScreen]);

  const hover = derive(tk, "view-preview-card", (k) => ({ hover: mixOklch(k.c.foreground, 6, "transparent") }));
  const scope = useMemo(() => `view-still-${filePath.replace(/[^\w-]/gu, "_").slice(-60)}`, [filePath]);
  const open = useCallback(() => onOpen(), [onOpen]);
  return (
    <col w={VIEW_TILE_W} gap={5}>
      <box w="full" h={MEDIA_TILE_HEIGHT} radius={radius.lg} clip={radius.lg} fill={tk.c.background}>
        {still ? (
          // Once settled, cache the scaled preview tree as a single tile bitmap so scrolling past
          // multiple View cards composites one quad per card instead of hundreds of scaled instances.
          <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} clip={radius.lg} cache={settled} inert>
            <col absolute={{ left: 0, top: 0 }} w={DESIGN_W} h={DESIGN_H} pad={DESIGN_PAD} scale={SCALE} origin={[0, 0]} inert enter={{ opacity: 0, dur: 0.2, bounce: 0 }}>
              <ViewRoot tree={still} dispatch={NOOP} scope={scope} maxHeight={DESIGN_H - DESIGN_PAD * 2} />
            </col>
          </box>
        ) : (
          <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center>
            <Icon icon={withStroke(Icons.stella.AppWindowMac, 1.6)} size={22} color={failed ? tk.c.textMuted : tk.c.border} />
          </box>
        )}
        <box
          absolute={{ left: 0, top: 0, right: 0, bottom: 0 }}
          role="button"
          focusable
          label={title ? `Open ${title}` : t("app.chat.endResource.openInPanel")}
          title={title}
          cursor="pointer"
          hoverFill={hover.hover}
          focusRing={{ color: tk.c.ring, width: 2, offset: -2 }}
          onPress={open}
        />
        <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} radius={radius.lg} border={tk.c.panelSurfaceBorder} inert />
      </box>
      <text size={fontSize.xs} lineHeight={fontSize.xs * 1.3} color={tk.c.mutedForeground} nowrap truncate>
        {title}
      </text>
    </col>
  );
});
