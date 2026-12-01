import { AGENT_IDS } from "@stella/contracts/agent-runtime";
import type { BoardItem, BoardOpResult, StepOp, TaskStep } from "@stella/contracts/backend/activity";
import { BackendClient } from "@stella/contracts/backend/client";
import type { ToolContext, ToolDefinition } from "../types.js";
import {
  BOARD_TOOL_DESCRIPTION,
  BOARD_TOOL_NAME,
  BOARD_TOOL_PARAMETERS,
  STEPS_TOOL_DESCRIPTION,
  STEPS_TOOL_NAME,
  STEPS_TOOL_PARAMETERS,
  boardResultText,
  stepsArgsToOps,
  stepsResultText,
} from "./activity-def.js";

/** Where a host sends a task's step ops and the orchestrator's board ops (the account's activity store). */
export type ActivityWriter = {
  steps(args: { conversationId: string; agentId: string; ops: StepOp[] }): Promise<{ steps: TaskStep[] }>;
  board(args: { conversationId: string; ops: unknown[] }): Promise<{ results: BoardOpResult[]; items: BoardItem[] }>;
};

/** A computer's activity writer: the account's store while signed in, else the computer's own. */
export const cloudSessionActivityWriter = (
  getCloudBackendAuth: () => { baseUrl: string; authToken: string } | null,
): ActivityWriter => {
  const withClient = async <T>(run: (client: BackendClient) => Promise<T>): Promise<T> => {
    const auth = getCloudBackendAuth();
    if (!auth) throw new Error("The board isn't available yet: Stella is still starting.");
    const client = new BackendClient({ baseUrl: auth.baseUrl, getToken: async () => getCloudBackendAuth()?.authToken ?? auth.authToken });
    try {
      return await run(client);
    } finally {
      client.dispose();
    }
  };
  return {
    steps: (args) => withClient((client) => client.call("activity.steps", args)),
    board: (args) => withClient((client) => client.call("activity.board", args as never)),
  };
};

const failure = (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) });

export const createStepsTool = (writer: ActivityWriter): ToolDefinition => ({
  name: STEPS_TOOL_NAME,
  label: "Steps",
  description: STEPS_TOOL_DESCRIPTION,
  parameters: STEPS_TOOL_PARAMETERS,
  replay: "safe",
  agentTypes: [AGENT_IDS.GENERAL],
  execute: async (args, context: ToolContext) => {
    const ops = stepsArgsToOps(args);
    if ("error" in ops) return { error: ops.error };
    const agentId = context.agentId;
    if (!context.conversationId || !agentId) return { error: "Steps are for tasks." };
    try {
      const { steps } = await writer.steps({ conversationId: context.conversationId, agentId, ops });
      return { result: stepsResultText(steps) };
    } catch (error) {
      return failure(error);
    }
  },
});

export const createBoardTool = (writer: ActivityWriter): ToolDefinition => ({
  name: BOARD_TOOL_NAME,
  label: "Board",
  description: BOARD_TOOL_DESCRIPTION,
  parameters: BOARD_TOOL_PARAMETERS,
  replay: "unsafe",
  agentTypes: [AGENT_IDS.ORCHESTRATOR],
  execute: async (args, context: ToolContext) => {
    if (!Array.isArray(args.ops)) return { error: "ops is a list." };
    if (!context.conversationId) return { error: "No conversation." };
    try {
      const { results } = await writer.board({ conversationId: context.conversationId, ops: args.ops });
      return { result: boardResultText(results) };
    } catch (error) {
      return failure(error);
    }
  },
});
