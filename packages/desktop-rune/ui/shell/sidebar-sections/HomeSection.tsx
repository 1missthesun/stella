import { fontSize, look, useTokens } from "../../theme";
import { NOTHING_IN_PROGRESS, WorkspaceSections } from "../workspace/WorkspaceSections";

function EmptyActivityOverview({ label = "No active tasks" }: { label?: string }) {
  const tk = useTokens();
  return (
    <row w="full" px={8} pt={14} pb={6} align="center">
      <text {...look(fontSize.sm, 400, { lh: 1.4 })} color={tk.c.textWeak}>
        {label}
      </text>
    </row>
  );
}

/**
 * desktop-ui's `ActivityOverview`: `.sidebar-search` holding the overview variant of the workspace sections.
 * Each level shrinks to what holds it (Rune columns keep their content's height unless told to), so a
 * long list stops at the popover's height and scrolls inside `#workspace-sections` instead of being cut off.
 */
export function ActivityOverview({
  onNavigate,
  firstFill,
  focus,
}: { onNavigate?: () => void; firstFill?: { height: number; restAfterMs: number }; focus?: "inbox" | "progress" } = {}) {
  return (
    <col id="sidebar-search" grow={1} shrink minH={0}>
      <col id="sidebar-search-body" shrink minH={0} px={8} pb={10}>
        <WorkspaceSections
          variant="overview"
          searchMode="quick"
          onNavigate={onNavigate}
          firstFill={firstFill}
          focus={focus}
          renderEmpty={() => <EmptyActivityOverview label={focus === "inbox" ? "Nothing needs you" : focus === "progress" ? NOTHING_IN_PROGRESS : undefined} />}
        />
      </col>
    </col>
  );
}
