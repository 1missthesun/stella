import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "@/shared/i18n";
import { isUserMessageOverflowing, shouldShowUserMessageToggle } from "@/app/chat/user-message-clamp";
import { derive, fontSize, mix, radius, useTokens } from "../theme";
import { modelMentionRuns, USER_MENTION_BOX } from "./ModelMentionText";
import { normalizedHttpUrl } from "@/features/chat/lib/stella-web-links";
import { openChatWebLink } from "./Markdown";
import { bubbleLinkLook, linkHref, withLinkRuns } from "./text-links";
import { BUBBLE_FEATURES, useChatSurfaceLook } from "./chat-text";

const CLAMP_LINES = 4;
/** A single-paragraph message this short fits comfortably inside four lines on any viewport, so
 *  mounting a hidden full-height twin and listening to `onSize` can never change its layout. */
const SHORT_MESSAGE_CHARS = 48;

const canSkipMeasure = (text: string) => text.length <= SHORT_MESSAGE_CHARS && !text.includes("\n") && !text.includes("@");

const bodyLook = (tokens: ReturnType<typeof useTokens>) =>
  derive(tokens, "user-body", (k) => ({
    mention: { color: k.c.chatUserBubbleText, bg: mix(k.c.chatUserBubbleText, 18, "transparent") },
    toggle: mix(k.c.chatUserBubbleText, 68, "transparent"),
    toggleHover: mix(k.c.chatUserBubbleText, 10, "transparent"),
    link: bubbleLinkLook(k.c.textInteractive, k.c.chatUserBubbleFill, k.c.chatUserBubbleText),
  }));

/** A web address pressed in a user's message opens as a reply's links do. */
const openUserMessageLink = (href: string | undefined) => {
  const url = href ? normalizedHttpUrl(href) : null;
  if (url) openChatWebLink(url);
};

/** The Show more row's height under a clamped message: its `mt`, `py` and line. */
export const USER_MESSAGE_TOGGLE_H = 6 + 2 * 2 + fontSize.sm;

/**
 * desktop-ui's `UserMessageBody`: the user's text clamped to four lines, with Show more / Show less when it overflows.
 * `ghost` lays it out without drawing it (its clamp and Show more included): a sent dictation's
 * bubble takes the size its message will have before the transcript is in. `standIn` draws it but
 * as a picture: nothing in it selects or presses (a sent dictation's blurred stand-in words). `overflows`, when
 * already known (`UserMessageMeasure`), shows Show more from the first frame rather than once the
 * text has been measured.
 */
export function UserMessageBody({ text, ghost = false, standIn = false, overflows }: { text: string; ghost?: boolean; standIn?: boolean; overflows?: boolean }) {
  const t = useT();
  const tokens = useTokens();
  const c = bodyLook(tokens);
  const [expanded, setExpanded] = useState(false);
  /** Unknown (`null`) until both texts are measured; `overflows` stands in until then. */
  const [overflowing, setOverflowing] = useState<boolean | null>(null);
  const clampedRef = useRef(0);
  const fullRef = useRef(0);
  const expandedRef = useRef(false);
  expandedRef.current = expanded;

  useLayoutEffect(() => {
    clampedRef.current = 0;
    fullRef.current = 0;
    setExpanded(false);
    setOverflowing(null);
  }, [text]);

  const checkOverflow = useCallback(() => {
    if (expandedRef.current) return;
    const ch = clampedRef.current;
    const fh = fullRef.current;
    if (ch > 0 && fh > 0) {
      setOverflowing(isUserMessageOverflowing({ scrollHeight: fh, clientHeight: ch }));
    }
  }, []);

  const onClampedSize = useCallback(
    (r: { h: number }) => {
      if (Math.abs(clampedRef.current - r.h) < 0.25) return;
      clampedRef.current = r.h;
      checkOverflow();
    },
    [checkOverflow],
  );

  const onFullSize = useCallback(
    (r: { h: number }) => {
      if (Math.abs(fullRef.current - r.h) < 0.25) return;
      fullRef.current = r.h;
      checkOverflow();
    },
    [checkOverflow],
  );

  const skipMeasure = canSkipMeasure(text);
  const showToggle = !skipMeasure && shouldShowUserMessageToggle({ overflowing: overflowing ?? overflows ?? false, expanded });
  const runs = useMemo(() => withLinkRuns(modelMentionRuns(text, c.mention, USER_MENTION_BOX), c.link), [c.mention, c.link, text]);
  const onLink = useCallback((link: string) => openUserMessageLink(linkHref(runs, link)), [runs]);
  const look = { ...useChatSurfaceLook().text, color: tokens.c.chatUserBubbleText, features: BUBBLE_FEATURES, wrapAnywhere: true };
  return (
    <col w="full" minW={0}>
      <col w="full" minW={0} align="stretch">
        <text {...look} spans={runs} selectable={!ghost && !standIn} hidden={ghost || undefined} inert={ghost || standIn || undefined} maxLines={expanded ? undefined : CLAMP_LINES} truncate={expanded ? undefined : "end"} onSize={skipMeasure ? undefined : onClampedSize} onLink={ghost || standIn ? undefined : onLink} />
        {expanded || skipMeasure ? null : <text {...look} spans={runs} absolute={{ left: 0, top: 0, right: -1 }} hidden inert onSize={onFullSize} />}
      </col>
      {showToggle && (ghost || standIn) ? (
        <box selfAlign="end" mt={6} py={2} hidden={ghost || undefined} inert>
          <text size={fontSize.sm} weight={500} lineHeight={fontSize.sm} color={c.toggle}>
            {t("app.chat.userMessage.showMore")}
          </text>
        </box>
      ) : showToggle ? (
        <box selfAlign="end" mt={6} py={2} radius={radius.sm} hoverFill={c.toggleHover} hoverGroup role="button" focusable label={expanded ? t("app.chat.userMessage.showLess") : t("app.chat.userMessage.showMore")} expanded={expanded} onPress={() => setExpanded((v) => !v)}>
          <text size={fontSize.sm} weight={500} lineHeight={fontSize.sm} color={c.toggle} hoverColor={tokens.c.chatUserBubbleText} selectable>
            {expanded ? t("app.chat.userMessage.showLess") : t("app.chat.userMessage.showMore")}
          </text>
        </box>
      ) : null}
    </col>
  );
}

export type UserMessageSize = { w: number; h: number; overflows: boolean };

/**
 * `text` laid out as a user bubble shows it, reported (`onMeasure`) without being drawn: the
 * clamped text's width and height and whether it runs past the clamp, all from one layout pass, as
 * the Show more row under it would take another.
 */
export function UserMessageMeasure({ text, onMeasure }: { text: string; onMeasure: (size: UserMessageSize) => void }) {
  const tokens = useTokens();
  const c = bodyLook(tokens);
  const [clamped, setClamped] = useState<{ w: number; h: number } | null>(null);
  const [fullH, setFullH] = useState(0);
  const report = useRef(onMeasure);
  report.current = onMeasure;
  useLayoutEffect(() => {
    if (clamped && fullH > 0) report.current({ w: clamped.w, h: clamped.h, overflows: isUserMessageOverflowing({ scrollHeight: fullH, clientHeight: clamped.h }) });
  }, [clamped, fullH]);
  const runs = modelMentionRuns(text, c.mention, USER_MENTION_BOX);
  const look = { ...useChatSurfaceLook().text, features: BUBBLE_FEATURES, wrapAnywhere: true };
  return (
    <col w="fit" minW={0} hidden inert>
      <text {...look} spans={runs} maxLines={CLAMP_LINES} truncate="end" onSize={(r) => setClamped({ w: r.w, h: r.h })} />
      <text {...look} spans={runs} absolute={{ left: 0, top: 0, right: -1 }} onSize={(r) => setFullH(r.h)} />
    </col>
  );
}
