import { useContext } from "react";
import { MEET_STELLA_GUIDE_TITLE, welcomeText, type WelcomeMark } from "@stella/contracts/welcome-message";
import { Markdown } from "@/app/chat/Markdown";
import { FilePillButton } from "@/app/chat/FilePills";
import { ChatMessagesContext } from "@/context/chat-messages-context";
import { ConnectPlanChoices } from "@/features/chat/connect-plan/ConnectPlanChoices";
import { STELLA_SEND_MESSAGE_EVENT } from "@/shared/lib/stella-send-message";
import { ArrowUp } from "@/ui/icons";
import { openMeetStellaGuide } from "./open-meet-stella-guide";

function GuideStarter({ prompt }: { prompt: string }) {
  const messages = useContext(ChatMessagesContext);
  if (messages?.some((message) => message.type === "user_message")) return null;
  return (
    <button
      type="button"
      className="welcome-guide-starter"
      data-testid="welcome-guide-starter"
      onClick={() => window.dispatchEvent(new CustomEvent(STELLA_SEND_MESSAGE_EVENT, { detail: { text: prompt } }))}
    >
      <span className="welcome-guide-starter__text">{prompt}</span>
      <ArrowUp size={15} aria-hidden />
    </button>
  );
}

// Stella's first message: the same words every client shows and the model
// reads (contracts). From a stella.sh guide it names that task, with the plans
// that suit it and the guide's own request one tap away; otherwise two short
// lines with the Meet Stella guide under them the way a file Stella made sits
// under its message.
export function WelcomeMessage({ mark, conversationId = null }: { mark?: WelcomeMark | null; conversationId?: string | null }) {
  const guide = mark?.guide;
  return (
    <div data-testid="welcome-message">
      <Markdown text={welcomeText(mark)} cacheKey={guide ? `welcome:${guide.id}` : "welcome"} hideHorizontalRules />
      {guide ? (
        <>
          {guide.needsTopModel ? (
            <ConnectPlanChoices
              conversationId={conversationId}
              {...(guide.recommended ? { recommended: guide.recommended } : {})}
              continueAfter={false}
            />
          ) : null}
          <GuideStarter prompt={guide.prompt} />
        </>
      ) : (
        <div className="agent-activity-files agent-activity-files--bubble">
          <div className="agent-activity-files__pills">
            <FilePillButton
              kind="canvas"
              name={MEET_STELLA_GUIDE_TITLE}
              title={MEET_STELLA_GUIDE_TITLE}
              onOpen={openMeetStellaGuide}
            />
          </div>
        </div>
      )}
    </div>
  );
}
