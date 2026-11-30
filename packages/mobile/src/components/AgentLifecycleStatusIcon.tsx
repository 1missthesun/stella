import type { TaskLifecycleStatus } from "@stella/contracts/agent-runtime";
import { BoardStatusGlyph, type BoardGlyphKind } from "./BoardStatusGlyph";

const LIFECYCLE_GLYPH: Record<TaskLifecycleStatus, BoardGlyphKind> = {
  running: "working",
  completed: "done",
  error: "error",
  canceled: "skipped",
};

export function AgentLifecycleStatusIcon({
  status,
  size,
  color,
}: {
  status: TaskLifecycleStatus;
  size: number;
  color: string;
}) {
  return (
    <BoardStatusGlyph
      kind={LIFECYCLE_GLYPH[status]}
      size={size}
      color={color}
      opacity={status === "canceled" ? 0.5 : status === "completed" ? 0.8 : 1}
    />
  );
}
