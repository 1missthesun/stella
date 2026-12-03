import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useChatRuntime } from "@/context/use-chat-runtime";
import { useUiState } from "@/context/ui-state";
import { useViewState } from "@/platform/view-state/view-state";
import { Icon, type IconData } from "../kit";
import { APP_TEXT, BODY_TEXT, TextScope } from "../kit/compat";
import { useViewport } from "../kit/viewport";
import { ActivityOverview } from "../shell/sidebar-sections/HomeSection";
import { Panel } from "../shell/topbar/chrome";
import { chromeGlass, GlassSheen } from "../shell/glass";
import { onPhone } from "../shell/phone";
import { useActivityBoard } from "../shell/workspace/ActivityBoard";
import { useInboxEmailItems } from "../shell/workspace/InboxEmailRows";
import { ACTIVITY_SCALE, ActivityScaleScope, activityMenuSize } from "../shell/workspace/activity-rows";
import { useTokens } from "../theme";

// Desktop master's composer Inbox (ComposerActivityRow's `ComposerInboxButton`, 5674ccf02), for the
// phone as well: a circular Liquid Glass button outside the composer pill's left edge.

/** Crisp inbox tray icon. */
const INBOX_TRAY_ICON: IconData = {
  name: "composer-activity/inbox-tray",
  view: 24,
  body: `<g fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 13.5h4.6l1.6 2.6h4.6l1.6-2.6h4.6"/><path d="M6.2 5.5h11.6l2.7 8v4.3a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7v-4.3l2.7-8z"/></g>`,
};

/** The desktop's circle beside its 46 pt composer; the phone's beside its 56 pt pill. */
export const COMPOSER_INBOX_SIZE = 40;
export const PHONE_COMPOSER_INBOX_SIZE = 48;

/**
 * Inbox unread state: board `needs_you` items plus the connected Email page's `Needs you` items. The
 * blue dot lights only for items not seen when Inbox was last opened; while `open`, everything shown
 * is marked seen (kept across launches).
 */
function useInboxUnread(open: boolean): { needsYouCount: number; hasUnseen: boolean } {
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
    if (!open || !hasUnseen) return;
    // Defer marking seen until after the opening glass morph settles so frame 1 stays commit-free.
    const timer = window.setTimeout(() => setSeenIds(inboxIds), 520);
    return () => window.clearTimeout(timer);
  }, [open, hasUnseen, inboxIds, setSeenIds]);
  return { needsYouCount, hasUnseen };
}

/**
 * The tray icon with a calm 8 pt blue dot for unseen items (cleared on open). Pressing it morphs the
 * glass circle into the Inbox panel above it: `Needs you` only (the board's, plus the connected Email
 * page's).
 */
export const ComposerInboxButton = memo(function ComposerInboxButton({
  id = "composer-inbox-button",
  hitPad,
}: {
  id?: string;
  /** Room around the circle (points per side) that also opens it, without moving anything drawn. */
  hitPad?: { left: number; top: number; right: number; bottom: number };
}) {
  const tk = useTokens();
  const phone = onPhone();
  // On the phone, the composer pill's own glass, so the two read as one control group.
  const m = phone ? chromeGlass(tk).composer : chromeGlass(tk).controls;
  const scale = phone ? ACTIVITY_SCALE.phone : ACTIVITY_SCALE.desktop;
  const [menuOpen, setMenuOpen] = useState(false);
  const { needsYouCount, hasUnseen } = useInboxUnread(menuOpen);
  const menuW = useViewport((w, h) => activityMenuSize(scale, w, h).w, menuOpen);
  const menuMaxH = useViewport((w, h) => activityMenuSize(scale, w, h).maxH, menuOpen);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const onPress = useCallback(() => setMenuOpen((open) => !open), []);
  const size = phone ? PHONE_COMPOSER_INBOX_SIZE : COMPOSER_INBOX_SIZE;
  const iconSize = phone ? 21 : 17;
  const r = size / 2;
  const ariaLabel = needsYouCount > 0 ? `Inbox, ${needsYouCount} need${needsYouCount === 1 ? "s" : ""} you` : "Inbox";

  const button = (
      <box shrink={false}>
        <box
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
          hoverGroup={!phone}
          focusRing={{ color: tk.c.ring, width: 2, offset: 0, radius: r }}
          onPress={onPress}
        >
          <GlassSheen radius={r} />
          <box w={iconSize} h={iconSize} center>
            <Icon icon={INBOX_TRAY_ICON} size={iconSize} color={phone ? tk.c.textBase : menuOpen ? tk.c.textStrong : tk.c.textBase} hoverColor={phone ? undefined : tk.c.textStrong} />
          </box>
        </box>
        {hasUnseen && !menuOpen ? (
          <box
            id={`${id}-dot`}
            absolute={{ top: phone ? 2 : 1, right: phone ? 2 : 1 }}
            w={8}
            h={8}
            radius={4}
            fill={tk.c.primary}
            shadows={[{ spread: 1.5, color: tk.c.background }]}
            enter={{ opacity: 0, scale: 0.6, dur: 0.2, bounce: 0 }}
            exit={phone ? undefined : { opacity: 0, dur: 0.16 }}
            inert
          />
        ) : null}
      </box>
  );

  return (
    <>
      {hitPad ? (
        <box
          shrink={false}
          pl={hitPad.left}
          pt={hitPad.top}
          pr={hitPad.right}
          pb={hitPad.bottom}
          ml={-hitPad.left}
          mt={-hitPad.top}
          mr={-hitPad.right}
          mb={-hitPad.bottom}
          onPress={onPress}
        >
          {button}
        </box>
      ) : (
        button
      )}

      <Panel
        id={`${id}-menu`}
        anchor={id}
        side="top"
        align="start"
        open={menuOpen}
        onClose={closeMenu}
        modal
        // The phone opens it like its activity pill's panel (`StatusPill`): the glass grows out of the
        // button's own spot and shrinks back into it (`menuGlass().morph`). The desktop keeps the
        // in-place replace-morph of its standalone composer buttons.
        replace={!phone}
        gap={-size}
        w={menuW}
        maxH={menuMaxH}
        label="Inbox"
      >
        <col w="full" maxH={menuMaxH} shrink minH={0}>
          <TextScope base={phone ? APP_TEXT : BODY_TEXT}>
            <ActivityScaleScope scale={scale}>
              <ActivityOverview onNavigate={closeMenu} focus="inbox" firstFill={phone ? { height: menuMaxH, restAfterMs: 520 } : undefined} />
            </ActivityScaleScope>
          </TextScope>
        </col>
      </Panel>
    </>
  );
});
