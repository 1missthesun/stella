// A `view` tool View as a card under its reply, the way the chat shows files: a still of the
// view's first screen with its title under it, opening the whole view where the live card's
// expand button opens it. The still is the view's own tree, drawn once at the live card's size and
// scaled down: the card runs the view only until its first screen settles, keeps that tree, and
// lets the run go, so a chat full of views costs what a chat full of pictures does. While the view
// is open, its panel hands each new screen here (noteViewScreen), so the card shows what the user
// left it at rather than its first screen. Views written
// inside a reply (```view blocks, InlineView.tsx) stay live in the bubble.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ViewChild } from "@stella/views/protocol";
import type { ViewRelease } from "@stella/views/session";
import { useT } from "@/shared/i18n";
import { Icon, Icons, useRetainedSurfaceActive, useSurfaceCovered, withStroke } from "../kit";
import { derive, fontSize, look, mixOklch, radius, useTokens } from "../theme";
import { useChatRowVisible } from "../chat/row-visibility";
import { ViewRoot } from "./ViewRenderer";

/** The card's widest; narrower where the chat is (a phone), the still keeping its 16:10. */
export const VIEW_PREVIEW_W = 352;
const ASPECT = 16 / 10;
/** The still is a 640-wide card's first screen, at 16pt padding, scaled to the card. */
const DESIGN_W = 640;
const DESIGN_H = DESIGN_W / ASPECT;
const DESIGN_PAD = 16;
/** After a run's first tree, how long its later trees (data arriving, a first animation) still count. */
const SETTLE_MS = 900;
const STILLS_MAX = 96;
const TITLE = look(fontSize.sm, 500, { lh: 1.35 });
const NOOP = () => undefined;
/** The still is a picture: nothing in it opens a dialog, takes focus or plays. */
const STILL = { still: true } as const;

/** The open view's newest screen reaches an on-screen card at most this often. */
const FOLLOW_MS = 250;

/** Each view's newest still by theme, with when it was taken: a card that scrolls back in draws it without a run. */
type Still = { tree: ViewChild; at: number };
const stills = new Map<string, Still>();
const stillListeners = new Map<string, Set<() => void>>();
const stillKey = (filePath: string, dark: boolean) => `${filePath}\n${dark ? "dark" : "light"}`;
function keepStill(key: string, tree: ViewChild, version = 0): void {
  stills.delete(key);
  stills.set(key, { tree, at: Math.max(Date.now(), version) });
  if (stills.size > STILLS_MAX) stills.delete(stills.keys().next().value!);
  for (const listener of stillListeners.get(key) ?? []) listener();
}
function onStill(key: string, listener: () => void): () => void {
  let set = stillListeners.get(key);
  if (!set) stillListeners.set(key, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) stillListeners.delete(key);
  };
}
/** A screen of the live view from the surface showing it, so its chat card keeps up. */
export function noteViewScreen(filePath: string, dark: boolean, tree: ViewChild): void {
  keepStill(stillKey(filePath, dark), tree);
}
/** A still taken before the card's version was written shows older code: the card runs the view again. */
const current = (still: Still | undefined, version: number): ViewChild | null => (still && still.at >= version ? still.tree : null);

export const ViewPreviewCard = memo(function ViewPreviewCard({ filePath, title, version, onOpen }: { filePath: string; title: string; version: number; onOpen: () => void }) {
  const t = useT();
  const tk = useTokens();
  const views = globalThis.stella.views;
  const key = stillKey(filePath, tk.dark);
  const [still, setStill] = useState<ViewChild | null>(() => current(stills.get(key), version) ?? stills.get(key)?.tree ?? null);
  const [failed, setFailed] = useState(false);
  const theme = useMemo(() => ({ dark: tk.dark, accent: tk.c.interactive, platform: "desktop" as const }), [tk]);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  // Only a card on screen runs its view to take the still.
  const active = useRetainedSurfaceActive();
  const covered = useSurfaceCovered();
  const inViewport = useChatRowVisible();
  const onScreen = active && !covered && inViewport;
  const kept = current(stills.get(key), version);
  useEffect(() => {
    setStill(current(stills.get(key), version) ?? stills.get(key)?.tree ?? null);
    setFailed(false);
  }, [key, version]);
  useEffect(() => {
    if (!onScreen) return;
    let timer: number | null = null;
    const show = () => {
      timer = null;
      const latest = current(stills.get(key), version);
      if (latest) setStill(latest);
    };
    show();
    const stop = onStill(key, () => {
      timer ??= window.setTimeout(show, FOLLOW_MS);
    });
    return () => {
      stop();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [key, version, onScreen]);
  useEffect(() => {
    if (!views || kept || !onScreen) return;
    let firstAt: number | null = null;
    let last: ViewChild | null = null;
    let release: ViewRelease | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      timer = null;
      if (last) keepStill(key, last, version);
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
  }, [views, filePath, key, version, kept, onScreen]);

  const hover = derive(tk, "view-preview-card", (k) => ({ hover: mixOklch(k.c.foreground, 5, "transparent"), title: k.c.textStrong }));
  const [width, setWidth] = useState(VIEW_PREVIEW_W);
  const scale = width / DESIGN_W;
  const scope = useMemo(() => `view-still-${filePath.replace(/[^\w-]/gu, "_").slice(-60)}`, [filePath]);
  const open = useCallback(() => onOpen(), [onOpen]);
  return (
    <col w="full" maxW={VIEW_PREVIEW_W} minW={0} gap={7}>
      <box w="full" aspect={ASPECT} radius={radius.lg} clip={radius.lg} fill={tk.c.background} onSize={(r) => setWidth((w) => (Math.abs(w - r.w) < 0.5 ? w : r.w))}>
        {still ? (
          <col absolute={{ left: 0, top: 0 }} w={DESIGN_W} h={DESIGN_H} pad={DESIGN_PAD} scale={scale} origin={[0, 0]} inert enter={{ opacity: 0, dur: 0.2, bounce: 0 }}>
            <ViewRoot tree={still} dispatch={NOOP} scope={scope} maxHeight={DESIGN_H - DESIGN_PAD * 2} front={false} mode={STILL} />
          </col>
        ) : (
          <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center>
            <Icon icon={withStroke(Icons.stella.AppWindowMac, 1.6)} size={26} color={failed ? tk.c.textMuted : tk.c.border} />
          </box>
        )}
        <box
          absolute={{ left: 0, top: 0, right: 0, bottom: 0 }}
          role="button"
          focusable
          label={title ? `Open ${title}` : t("common.open")}
          title={title}
          cursor="pointer"
          hoverFill={hover.hover}
          focusRing={{ color: tk.c.ring, width: 2, offset: -2 }}
          onPress={open}
        />
        <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} radius={radius.lg} border={tk.c.panelSurfaceBorder} inert />
      </box>
      <text {...TITLE} px={2} color={hover.title} nowrap truncate>
        {title}
      </text>
    </col>
  );
});
