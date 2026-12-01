import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { AUTH_CHALLENGE_INLINE_PROTOCOL, isAuthChallengeEmbedMessage } from "@stella/contracts/auth-challenge";
import type { WebviewMessage, WebviewRequest } from "../../../host/rune-jsx/props";
import {
  completeInlineChallenge,
  noteInlineChallengePhase,
  readInlineChallenge,
  registerInlineChallengeSlot,
  subscribeInlineChallenge,
} from "@/platform/auth/challenge-token";
import { useTokens } from "../../theme";

const PROTOCOLS = [AUTH_CHALLENGE_INLINE_PROTOCOL];
const WIDGET_W = 300;
const WIDGET_H = 65;

/** Cloudflare's human check, drawn in the sign-in dialog when it needs a click; it stays out of sight while it solves on its own. */
export function InlineHumanCheck() {
  const tokens = useTokens();
  const dark = useRef(tokens.dark);
  dark.current = tokens.dark;
  useEffect(() => registerInlineChallengeSlot(() => dark.current), []);
  const check = useSyncExternalStore(subscribeInlineChallenge, readInlineChallenge, readInlineChallenge);
  const state = check?.state ?? null;

  const onRequest = useCallback((request: WebviewRequest) => {
    completeInlineChallenge(request.url);
    void stella.engine.webview
      .respond(request.rid, { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: "" })
      .catch(() => {});
  }, []);
  const onMessage = useCallback(
    (message: WebviewMessage) => {
      if (state && isAuthChallengeEmbedMessage(message.data)) noteInlineChallengePhase(state, message.data.phase);
    },
    [state],
  );

  if (!check) return null;
  const shown = check.phase === "interactive";
  return (
    // Rune creates a page only in a non-empty rect: one point of it runs the check out of sight.
    <col w="full" align="center" h={shown ? WIDGET_H : 1} mt={shown ? 4 : 0} clip={0} layout={0.24} inert={!shown}>
      <webview
        id={`human-check-${check.state}`}
        url={check.url}
        protocols={PROTOCOLS}
        transparent
        w={WIDGET_W}
        h={WIDGET_H}
        shrink={false}
        onRequest={onRequest}
        onMessage={onMessage}
      />
    </col>
  );
}
