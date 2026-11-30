// The Electron fallback can't draw Stella Views, so a reply's inline ```view blocks
// (@stella/contracts/inline-views) show here as one quiet pill naming each, between its prose,
// never as their source. The Rune chat (desktop-rune/ui/chat/ReplyBody.tsx) draws them live.
import { memo, useMemo } from "react";
import { splitInlineViews } from "@stella/contracts/inline-views";
import { DisplayTabIcon } from "@/features/workspace-display/icons";
import { useT } from "@/shared/i18n";
import { Markdown } from "@/app/chat/Markdown";
import "./agent-activity-row.css";

type ReplyTextWithViewsProps = {
  text: string;
  cacheKey: string;
  hiddenFilePaths?: readonly string[];
};

export const ReplyTextWithViews = memo(function ReplyTextWithViews({ text, cacheKey, hiddenFilePaths }: ReplyTextWithViewsProps) {
  const t = useT();
  const segments = useMemo(() => splitInlineViews(text), [text]);
  if (segments.length === 1 && segments[0]!.kind === "markdown") {
    return <Markdown text={text} cacheKey={cacheKey} hideHorizontalRules hiddenFilePaths={hiddenFilePaths} />;
  }
  let prose = 0;
  return (
    <>
      {segments.map((segment) => {
        if (segment.kind === "markdown") {
          const part = prose++;
          return <Markdown key={`md:${part}`} text={segment.text} cacheKey={`${cacheKey}:part${part}`} hideHorizontalRules hiddenFilePaths={hiddenFilePaths} />;
        }
        const name = segment.title || t("app.chat.inlineView.untitled");
        return (
          <div key={`view:${segment.index}`} className="inline-view-fallback">
            <span className="agent-activity-files__pill" title={name}>
              <span className="agent-activity-files__pill-open">
                <span className="agent-activity-files__pill-icon" aria-hidden="true">
                  <DisplayTabIcon kind="canvas" size={14} />
                </span>
                <span className="agent-activity-files__pill-name">{name}</span>
              </span>
            </span>
          </div>
        );
      })}
    </>
  );
});
