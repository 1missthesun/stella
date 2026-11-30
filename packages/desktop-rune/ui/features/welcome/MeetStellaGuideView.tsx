import { useMemo } from "react";
import { MEET_STELLA_GUIDE_VIEW_PATH, MEET_STELLA_GUIDE_VIEW_SOURCE } from "@stella/contracts/meet-stella-guide-view";
import { MEET_STELLA_GUIDE_SLUG, MEET_STELLA_GUIDE_TITLE } from "@stella/contracts/welcome-message";
import { ViewTabContent } from "../../views/ViewTabContent";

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

/** Native Stella View for the Meet Stella welcome guide (zero WebView / iframe). */
export default function MeetStellaGuideView() {
  useMemo(() => {
    offerMeetStellaGuide();
  }, []);
  return (
    <col id="meet-stella-guide" grow={1} minH={0}>
      <ViewTabContent filePath={MEET_STELLA_GUIDE_VIEW_PATH} shareable={false} />
    </col>
  );
}
