import { memo, useCallback } from "react";
import { EmptyState, type EmptyStateMotif } from "../../kit";
import { NOTHING_IN_PROGRESS, WorkspaceSections } from "../workspace/WorkspaceSections";

function EmptyActivityOverview({ label = "No active tasks", motif = "working" }: { label?: string; motif?: EmptyStateMotif }) {
  return <EmptyState id={`activity-empty-${motif}`} motif={motif} size="compact" title={label} />;
}

/**
 * desktop-ui's `ActivityOverview`: `.sidebar-search` holding the overview variant of the workspace sections.
 * Each level shrinks to what holds it (Rune columns keep their content's height unless told to), so a
 * long list stops at the popover's height and scrolls inside `#workspace-sections` instead of being cut off.
 */
export const ActivityOverview = memo(function ActivityOverview({
  onNavigate,
  firstFill,
  focus,
focus,
}: { onNavigate?: () => void; firstFill?: { height: number; restAfterMs: number }; focus?: "inbox" | "progress" } = {}) {
  const renderEmpty = useCallback(
    () => (
      <EmptyActivityOverview
      motif={focus === "inbox" ? "inbox" : "working"}
      label={focus === "inbox" ? "Nothing needs you" : focus === "progress" ? NOTHING_IN_PROGRESS : undefined}
    />
    ),
    [focus],
  );
  return (
    <col id="sidebar-search" grow={1} shrink minH={0}>
      <col id="sidebar-search-body" shrink minH={0}>
        <WorkspaceSections
          variant="overview"
          searchMode="quick"
          onNavigate={onNavigate}
          focus={focus}
          renderEmpty={renderEmpty}
        />
      </col>
    </col>
  );
});
