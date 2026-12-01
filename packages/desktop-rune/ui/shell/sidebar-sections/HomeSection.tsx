import { fontSize, look, useTokens } from "../../theme";
import { WorkspaceSections } from "../workspace/WorkspaceSections";

function EmptyActivityOverview() {
  const tk = useTokens();
  return (
    <row w="full" px={8} pt={14} pb={6} align="center">
      <text {...look(fontSize.sm, 400, { lh: 1.4 })} color={tk.c.textWeak}>
        No active tasks
      </text>
    </row>
  );
}

/**
 * desktop-ui's `ActivityOverview`: `.sidebar-search` holding the overview variant of the workspace sections.
 * Each level shrinks to what holds it (Rune columns keep their content's height unless told to), so a
 * long list stops at the popover's height and scrolls inside `#workspace-sections` instead of being cut off.
 */
export function ActivityOverview({ onNavigate, firstFill }: { onNavigate?: () => void; firstFill?: { height: number; restAfterMs: number } } = {}) {
  return (
    <col id="sidebar-search" grow={1} shrink minH={0}>
      <col id="sidebar-search-body" shrink minH={0} px={8} pb={10}>
        <WorkspaceSections
          variant="overview"
          searchMode="quick"
          onNavigate={onNavigate}
          firstFill={firstFill}
          renderEmpty={() => <EmptyActivityOverview />}
        />
      </col>
    </col>
  );
}
