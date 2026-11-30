import type { TSchema } from "@sinclair/typebox";
import type { BoardItem, BoardOpResult } from "@stella/contracts/backend/activity";
import {
  BOARD_TOOL_DESCRIPTION,
  BOARD_TOOL_NAME,
  BOARD_TOOL_PARAMETERS,
  boardResultText,
} from "@stella/runtime/kernel/tools/defs/activity-def.js";
import type { CloudCodeSourceAgentTool } from "./cloud-code-tool.js";
import type { OwnerInternalCall } from "./owner-store/registry.js";

/** The cloud orchestrator's board of this conversation's topics (`activity.board`), as on a computer. */
export const createCloudBoardTool = (context: {
  conversationId: string;
  ownerInternal: OwnerInternalCall;
}): CloudCodeSourceAgentTool => ({
  name: BOARD_TOOL_NAME,
  label: "Board",
  description: BOARD_TOOL_DESCRIPTION,
  parameters: BOARD_TOOL_PARAMETERS as unknown as TSchema,
  replay: "unsafe",
  execute: async (_toolCallId, params) => {
    const ops = (params as { ops?: unknown } | undefined)?.ops;
    if (!Array.isArray(ops)) return { content: [{ type: "text", text: "ops is a list." }], details: null, isError: true };
    try {
      const { results } = (await context.ownerInternal("activity.board", {
        conversationId: context.conversationId,
        ops,
      })) as { results: BoardOpResult[]; items: BoardItem[] };
      return { content: [{ type: "text", text: boardResultText(results) }], details: null };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], details: null, isError: true };
    }
  },
});
