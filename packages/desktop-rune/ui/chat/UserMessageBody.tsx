import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useT } from "@/shared/i18n";
import { isUserMessageOverflowing, shouldShowUserMessageToggle } from "@/app/chat/user-message-clamp";
import { derive, fontSize, mix, radius, useTokens } from "../theme";
import { modelMentionRuns, USER_MENTION_BOX } from "./ModelMentionText";
import { BUBBLE_FEATURES, useChatSurfaceLook } from "./chat-text";

const CLAMP_LINES = 4;
/** A single-paragraph message this short fits comfortably inside four lines on any viewport, so
 *  mounting a hidden full-height twin and listening to `onSize` can never change its layout. */
const SHORT_MESSAGE_CHARS = 48;

const canSkipMeasure = (text: string) => text.length <= SHORT_MESSAGE_CHARS && !text.includes("\n") && !text.includes("@");

/** desktop-ui's `UserMessageBody`: the user's text clamped to four lines, with Show more / Show less when it overflows. */
export function UserMessageBody({ text }: { text: string }) {
  const t = useT();
  const tokens = useTokens();
  const c = derive(tokens, "user-body", (k) => ({
    mention: { color: k.c.chatUserBubbleText, bg: mix(k.c.chatUserBubbleText, 18, "transparent") },
    toggle: mix(k.c.chatUserBubbleText, 68, "transparent"),
    toggleHover: mix(k.c.chatUserBubbleText, 10, "transparent"),
  }));
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const clampedRef = useRef(0);
  const fullRef = useRef(0);
  const expandedRef = useRef(false);
  expandedRef.current = expanded;

  useLayoutEffect(() => {
    clampedRef.current = 0;
    fullRef.current = 0;
    setExpanded(false);
    setOverflowing(false);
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
  const showToggle = !skipMeasure && shouldShowUserMessageToggle({ overflowing, expanded });
  const runs = modelMentionRuns(text, c.mention, USER_MENTION_BOX);
  const look = { ...useChatSurfaceLook().text, color: tokens.c.chatUserBubbleText, features: BUBBLE_FEATURES };
  return (
    <col w="full" minW={0}>
      <col w="full" minW={0} align="stretch">
        <text {...look} spans={runs} selectable maxLines={expanded ? undefined : CLAMP_LINES} truncate={expanded ? undefined : "end"} onSize={skipMeasure ? undefined : onClampedSize} />
        {expanded || skipMeasure ? null : <text {...look} spans={runs} absolute={{ left: 0, top: 0, right: -1 }} hidden inert onSize={onFullSize} />}
      </col>
      {showToggle ? (
        <box selfAlign="end" mt={6} py={2} radius={radius.sm} hoverFill={c.toggleHover} hoverGroup role="button" focusable label={expanded ? t("app.chat.userMessage.showLess") : t("app.chat.userMessage.showMore")} expanded={expanded} onPress={() => setExpanded((v) => !v)}>
          <text size={fontSize.sm} weight={500} lineHeight={fontSize.sm} color={c.toggle} hoverColor={tokens.c.chatUserBubbleText} selectable>
            {expanded ? t("app.chat.userMessage.showLess") : t("app.chat.userMessage.showMore")}
          </text>
        </box>
      ) : null}
    </col>
  );
}
