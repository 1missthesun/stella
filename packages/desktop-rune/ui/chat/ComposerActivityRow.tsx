import { Surface } from "../looks/seams";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { useUiState } from "@/context/ui-state";
import { useViewState } from "@/platform/view-state/view-state";
import { deriveRunningActivityIndicatorEntries } from "@/features/chat/lib/event-transforms";
import { Icon, type IconData } from "../kit";
import { BODY_TEXT, TextScope } from "../kit/compat";
import { useViewport } from "../kit/viewport";
import { useMenuTriggerPress } from "../kit/menu-switch";
import { ActivityOverview } from "../shell/sidebar-sections/HomeSection";
import { Panel } from "../shell/topbar/chrome";
import { chromeGlass, GlassSheen } from "../shell/glass";
import { useActivityBoard } from "../shell/workspace/ActivityBoard";
import { useInboxEmailItems } from "../shell/workspace/InboxEmailRows";
import { ACTIVITY_SCALE, ActivityScaleScope, activityMenuSize } from "../shell/workspace/activity-rows";
import { derive, look, mixOklch, useTokens, type Tokens } from "../theme";

/** Crisp inbox tray icon for the above-composer Inbox pill. */
export const INBOX_TRAY_ICON: IconData = {
  name: "composer-activity/inbox-tray",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 13.5h4.6l1.6 2.6h4.6l1.6-2.6h4.6"/><path d="M6.2 5.5h11.6l2.7 8v4.3a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7v-4.3l2.7-8z"/></g>`,
};

/** Crisp static stacked-layers icon for the Progress pill (no spinner). */
const PROGRESS_LAYERS_ICON: IconData = {
  name: "composer-activity/progress-layers",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.2 3.4 7.6 12 12l8.6-4.4L12 3.2z"/><path d="m3.4 12 8.6 4.4 8.6-4.4"/><path d="m3.4 16.4 8.6 4.4 8.6-4.4"/></g>`,
};

function activityRowLook(t: Tokens) {
  return derive(t, "composer-activity-row", (t) => ({
    hover: mixOklch(t.c.foreground, t.dark ? 7 : 5.5, "transparent"),
    open: mixOklch(t.c.foreground, t.dark ? 11.5 : 9, "transparent"),
    // Muted zinc badge for the running count: present but quieter than the blue Needs-you badge.
    mutedBadge: mixOklch(t.c.foreground, t.dark ? 40 : 50, t.c.background),
    mutedBadgeText: t.dark ? t.c.foreground : t.c.background,
  }));
}

export type StellaActivitySurface = "bare" | "glass";

export type DockPillKind = "inbox" | "progress";

export type StellaActivityPillProps = {
  id?: string;
  kind?: DockPillKind;
  surface?: StellaActivitySurface;
  popoverSide?: "top" | "bottom";
  popoverAlign?: "start" | "center" | "end";
  pillHeight?: number;
  textSize?: number;
};

type TriggerInnerProps = {
  id: string;
  surface: StellaActivitySurface;
  icon: IconData;
  menuOpen: boolean;
  ariaLabel: string;
  pillHeight: number;
  label: string;
  badgeCount: number;
  badgeTone: "primary" | "muted";
  /** Show a calm blue unread dot instead of a numbered badge. */
  unreadDot?: boolean;
  textSize: number;
  onPress: () => void;
};

function DockPillTrigger({
  id,
  surface,
  icon,
  menuOpen,
  ariaLabel,
  pillHeight,
  label,
  badgeCount,
  badgeTone,
  unreadDot = false,
  textSize,
  onPress,
}: TriggerInnerProps) {
  const tk = useTokens();
  const l = activityRowLook(tk);
  useMenuTriggerPress(id, onPress);
  const glass = surface === "glass";
  const m = glass ? chromeGlass(tk).controls : null;
  const radius = pillHeight / 2;
  const labelLook = useMemo(() => look(textSize, 500, { lh: 1.3, em: -0.008 }), [textSize]);
  const badgeLook = useMemo(() => look(10.5, 600, { lh: 1 }), []);
  const badgeFill = badgeTone === "primary" ? tk.c.primary : l.mutedBadge;
  const badgeText = badgeTone === "primary" ? tk.c.primaryForeground : l.mutedBadgeText;

  return (
    <box shrink={false}>
      <Surface slot="composer.control" as="row" variant="activity"
        id={id}
        role="button"
        label={ariaLabel}
        focusable
        noWindowDrag
        h={pillHeight}
        minH={pillHeight}
        maxH={pillHeight}
        minW={pillHeight}
        pl={11}
        pr={13}
        gap={7}
        align="center"
        justify="center"
        shrink={false}
        radius={radius}
        fx={m?.fx}
        fill={glass ? m?.fill : menuOpen ? l.open : undefined}
        border={m?.border}
        shadows={m?.shadows}
        hover={glass ? undefined : menuOpen ? l.open : l.hover}
        hoverGroup
        focusRing={{ width: 2, offset: 0, color: tk.c.ring, radius }}
        motion={glass ? undefined : { dur: 0.14 }}
        onPress={onPress}
      >
        {glass ? <GlassSheen radius={radius} /> : null}
        <box w={16} h={16} center shrink={false}>
          <Icon icon={icon} size={15} color={menuOpen ? tk.c.textStrong : tk.c.textBase} hoverColor={tk.c.textStrong} />
        </box>
        <text {...labelLook} color={menuOpen ? tk.c.textStrong : tk.c.textBase} hoverColor={tk.c.textStrong} nowrap>
          {label}
        </text>
      </Surface>
      {unreadDot ? (
        <box
          id={`${id}-dot`}
          absolute={{ top: -1, right: -1 }}
          w={8}
          h={8}
          radius={4}
          fill={tk.c.primary}
          shadows={[{ spread: 1.5, color: tk.c.background }]}
          inert
        />
      ) : badgeCount > 0 ? (
        <box
          id={`${id}-badge`}
          absolute={{ top: -5, right: -5 }}
          minW={18}
          h={18}
          px={4}
          radius={9}
          center
          fill={badgeFill}
          shadows={[{ spread: 1.5, color: tk.c.background }]}
          inert
        >
          <text {...badgeLook} color={badgeText} nowrap>
            {badgeCount > 99 ? "99+" : String(badgeCount)}
          </text>
        </box>
      ) : null}
    </box>
  );
}

/**
 * Inbox unread state: board `needs_you` items plus the connected Email page's `Needs you` items. The blue dot lights only for items not seen when
 * Inbox was last opened; while `open`, everything shown is marked seen (persisted across reloads).
 */
export function useInboxUnread(open: boolean): { needsYouCount: number; hasUnseen: boolean } {
  const chat = useChatRuntime();
  const conversationId = useUiState().state.conversationId;
  const board = useActivityBoard(conversationId, chat.conversation.tasks);
  const emailItems = useInboxEmailItems();
  const needsYouCount = board.board.needsYou.length + emailItems.length;
  const inboxIds = useMemo(
    () => [...board.board.needsYou.map((item) => `board:${item.id}`), ...emailItems.map((email) => `email:${email.id}:${email.at}`)],
    [board.board.needsYou, emailItems],
  );
  const [seenIds, setSeenIds] = useViewState<string[]>("composer-inbox-seen-ids", []);
  const hasUnseen = useMemo(() => {
    const seen = new Set(seenIds);
    return inboxIds.some((itemId) => !seen.has(itemId));
  }, [inboxIds, seenIds]);
  useEffect(() => {
    if (open && hasUnseen) setSeenIds(inboxIds);
  }, [open, hasUnseen, inboxIds, setSeenIds]);
  return { needsYouCount, hasUnseen };
}

/**
 * A bottom-left dock pill (bare or Liquid Glass). `inbox` opens strictly `Needs you` (board items plus
 * the connected Email page's `Needs you` items) with a blue unread dot that clears on open and relights only for unseen items; `progress` opens strictly `Working` and `Done` with a
 * muted badge counting running background tasks (hidden at zero). Never the reply's own working state.
 */
export const StellaActivityPill = memo(function StellaActivityPill({
  id = "composer-activity-row",
  kind = "inbox",
  surface = "bare",
  popoverSide = "top",
  popoverAlign = "start",
  pillHeight = 34,
  textSize = 13.5,
}: StellaActivityPillProps) {
  const chat = useChatRuntime();
  const tasks = chat.conversation.tasks;
  const runningCount = useMemo(() => deriveRunningActivityIndicatorEntries(tasks).length, [tasks]);
  const [menuOpen, setMenuOpen] = useState(false);
  const { needsYouCount, hasUnseen } = useInboxUnread(kind === "inbox" && menuOpen);

  const inbox = kind === "inbox";
  const label = inbox ? "Inbox" : "Progress";
  const badgeCount = inbox ? needsYouCount : runningCount;
  const ariaLabel = inbox
    ? needsYouCount > 0
      ? `Inbox, ${needsYouCount} need${needsYouCount === 1 ? "s" : ""} you`
      : "Inbox"
    : runningCount > 0
      ? `Progress, ${runningCount} ${runningCount === 1 ? "task" : "tasks"} running`
      : "Progress";

  const menuW = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).w, menuOpen);
  const menuMaxH = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).maxH, menuOpen);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const onPress = useCallback(() => setMenuOpen((open) => !open), []);

  return (
    <>
      <DockPillTrigger
        id={id}
        surface={surface}
        icon={inbox ? INBOX_TRAY_ICON : PROGRESS_LAYERS_ICON}
        menuOpen={menuOpen}
        ariaLabel={ariaLabel}
        pillHeight={pillHeight}
        label={label}
        badgeCount={inbox ? 0 : badgeCount}
        badgeTone={inbox ? "primary" : "muted"}
        unreadDot={inbox && hasUnseen && !menuOpen}
        textSize={textSize}
        onPress={onPress}
      />

      <Panel
        id={`${id}-menu`}
        anchor={id}
        side={popoverSide}
        align={popoverAlign}
        open={menuOpen}
        onClose={closeMenu}
        modal
        replace
        gap={-pillHeight}
        w={menuW}
        maxH={menuMaxH}
        label={label}
      >
        <col w="full" maxH={menuMaxH} shrink minH={0} clip={0}>
          <TextScope base={BODY_TEXT}>
            <ActivityScaleScope scale={ACTIVITY_SCALE.desktop}>
              <ActivityOverview onNavigate={closeMenu} focus={kind} />
            </ActivityScaleScope>
          </TextScope>
        </col>
      </Panel>
    </>
  );
});

/** Same footprint as the circular Liquid Glass control it replaced to the composer's left. */
export const COMPOSER_INBOX_SIZE = 40;

/**
 * Circular Liquid Glass Inbox button to the left of the composer pill: the tray icon with a calm 8pt blue dot for
 * unseen items (cleared on open). Pressing it morphs the glass circle into the Inbox panel above it (`Needs you`
 * plus the connected Email page's `Needs you` items).
 */
export const ComposerInboxButton = memo(function ComposerInboxButton({ id = "composer-inbox-button" }: { id?: string }) {
  const tk = useTokens();
  const m = chromeGlass(tk).controls;
  const [menuOpen, setMenuOpen] = useState(false);
  const { needsYouCount, hasUnseen } = useInboxUnread(menuOpen);
  useMenuTriggerPress(id, () => setMenuOpen(true));
  const menuW = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).w, menuOpen);
  const menuMaxH = useViewport((w, h) => activityMenuSize(ACTIVITY_SCALE.desktop, w, h).maxH, menuOpen);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const onPress = useCallback(() => setMenuOpen((open) => !open), []);
  const size = COMPOSER_INBOX_SIZE;
  const r = size / 2;
  const ariaLabel = needsYouCount > 0 ? `Inbox, ${needsYouCount} need${needsYouCount === 1 ? "s" : ""} you` : "Inbox";

  return (
    <>
      <box shrink={false}>
        <Surface slot="composer.control" as="box" variant="inbox"
          id={id}
          role="button"
          label={ariaLabel}
          title="Inbox"
          focusable
          noWindowDrag
          shrink={false}
          w={size}
          h={size}
          center
          radius={r}
          fx={m.fx}
          fill={m.fill}
          border={m.border}
          shadows={m.shadows}
          hoverGroup
          focusRing={{ color: tk.c.ring, width: 2, offset: 0, radius: r }}
          onPress={onPress}
        >
          <GlassSheen radius={r} />
          <box w={17} h={17} center>
            <Icon icon={INBOX_TRAY_ICON} size={17} color={menuOpen ? tk.c.textStrong : tk.c.textBase} hoverColor={tk.c.textStrong} />
          </box>
        </Surface>
        {hasUnseen && !menuOpen ? (
          <box
            id={`${id}-dot`}
            absolute={{ top: 1, right: 1 }}
            w={8}
            h={8}
            radius={4}
            fill={tk.c.primary}
            shadows={[{ spread: 1.5, color: tk.c.background }]}
            inert
          />
        ) : null}
      </box>

      <Panel
        id={`${id}-menu`}
        anchor={id}
        side="top"
        align="start"
        open={menuOpen}
        onClose={closeMenu}
        modal
        replace
        gap={-size}
        w={menuW}
        maxH={menuMaxH}
        label="Inbox"
      >
        <col w="full" maxH={menuMaxH} shrink minH={0} clip={0}>
          <TextScope base={BODY_TEXT}>
            <ActivityScaleScope scale={ACTIVITY_SCALE.desktop}>
              <ActivityOverview onNavigate={closeMenu} focus="inbox" />
            </ActivityScaleScope>
          </TextScope>
        </col>
      </Panel>
    </>
  );
});

/**
 * Above-composer row hosting `StellaActivityPill` on the left plus the 5-places glass pill on the right,
 * symmetrically inset 18px inside the composer pill shoulders.
 */
export const ComposerActivityRow = memo(function ComposerActivityRow({
  indicator,
  surface = "glass",
  align = "start",
  idleLabel,
  trailing,
}: {
  indicator: InlineWorkingIndicatorMountProps;
  surface?: "bare" | "glass";
  align?: "start" | "center";
  idleLabel?: string;
  trailing?: ReactNode;
}) {
  const narrow = useViewport((w) => w < COMPOSER_NARROW_W);
  const centered = align === "center" && !trailing;
  const shoulderInset = 18;

  return (
    <row w="full" px={narrow ? 8 : COMPOSER_CAPPED_PAD_X} pb={6} justify="center">
      <row
        w="full"
        maxW={narrow ? undefined : COMPOSER_MAX_W}
        pl={centered ? 0 : shoulderInset}
        pr={centered ? 0 : shoulderInset}
        align="center"
        justify={centered ? "center" : trailing ? "between" : "start"}
        gap={12}
      >
        <StellaActivityPill
          id="composer-activity-row"
          indicator={indicator}
          surface={surface}
          idleLabel={idleLabel}
          popoverSide="top"
          popoverAlign={centered ? "center" : "start"}
          markSize={22}
          pillHeight={34}
          textSize={13.5}
          showChevronWhenIdle
        />
        {trailing ? (
          <row align="center" shrink={false}>
            {trailing}
          </row>
        ) : null}
      </row>
    </row>
  );
});
