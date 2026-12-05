import { useEffect, useMemo } from "react";
import { MEET_STELLA_GUIDE_VIEW_PATH, MEET_STELLA_GUIDE_VIEW_SOURCE } from "@stella/contracts/meet-stella-guide-view";
import { MEET_STELLA_GUIDE_SLUG, MEET_STELLA_GUIDE_TITLE } from "@stella/contracts/welcome-message";
import { STELLA_SEND_MESSAGE_EVENT, type StellaSendMessageDetail } from "@/shared/lib/stella-send-message";
import { ViewTabContent } from "../../views/ViewTabContent";
import { closeMeetStellaGuide } from "./open-meet-stella-guide";

const offerMeetStellaGuide = () => {
  globalThis.stella.views?.offerMessages(
    [
      {
        toolEvents: [
          {
            type: "tool_result",
            timestamp: 1,
            payload: {
              toolName: "view",
              details: {
                filePath: MEET_STELLA_GUIDE_VIEW_PATH,
                slug: MEET_STELLA_GUIDE_SLUG,
                title: MEET_STELLA_GUIDE_TITLE,
                source: MEET_STELLA_GUIDE_VIEW_SOURCE,
                createdAt: 1,
              },
            },
          },
        ],
      },
    ],
    null,
  );
};

/**
 * The guide's "Your turn" requests go to the chat through the View's `stella.send` (views-host's
 * send bridge); once the chat takes one, the guide steps aside so the request is seen landing.
 */
const useCloseOnGuideSend = () => {
  useEffect(() => {
    const onSend = (event: Event) => {
      const detail = (event as CustomEvent<StellaSendMessageDetail>).detail;
      if (!detail) return;
      // Decided when the chat reports back, not now: the host may name the sending view (`viewPath`) in a
      // listener that runs after this one. The chat's bridge reports once it has the request, whether it
      // went, was queued, or is held ("Sign in to keep going"): the chat is where that shows, so the guide
      // steps aside either way. No report means no chat took it, and the guide stays.
      const report = detail.onResult;
      detail.onResult = (accepted) => {
        if (detail.viewPath === MEET_STELLA_GUIDE_VIEW_PATH) closeMeetStellaGuide();
        report?.(accepted);
      };
    };
    window.addEventListener(STELLA_SEND_MESSAGE_EVENT, onSend);
    return () => window.removeEventListener(STELLA_SEND_MESSAGE_EVENT, onSend);
  }, []);
};

/** Native Stella View for the Meet Stella welcome guide (zero WebView / iframe). */
export default function MeetStellaGuideView() {
  useMemo(() => {
    offerMeetStellaGuide();
  }, []);
  useCloseOnGuideSend();
  return (
    <col id="meet-stella-guide" grow={1} minH={0}>
      <ViewTabContent filePath={MEET_STELLA_GUIDE_VIEW_PATH} shareable={false} />
    </col>
  );
}
