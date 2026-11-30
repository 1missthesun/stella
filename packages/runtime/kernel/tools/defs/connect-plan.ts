import { AGENT_IDS } from "@stella/contracts/agent-runtime";
import type { ToolDefinition } from "../types.js";
import {
  CONNECT_PLAN_PLANS,
  CONNECT_PLAN_TOOL_DESCRIPTION,
  CONNECT_PLAN_TOOL_LABEL,
  CONNECT_PLAN_TOOL_NAME,
  CONNECT_PLAN_TOOL_PARAMETERS,
  CONNECT_PLAN_TOOL_RESULT,
  type ConnectPlanToolDetails,
  type ConnectPlanToolPlan,
} from "./connect-plan-def.js";

export const connectPlanTool: ToolDefinition = {
  name: CONNECT_PLAN_TOOL_NAME,
  label: CONNECT_PLAN_TOOL_LABEL,
  description: CONNECT_PLAN_TOOL_DESCRIPTION,
  parameters: CONNECT_PLAN_TOOL_PARAMETERS,
  replay: "safe",
  agentTypes: [AGENT_IDS.ORCHESTRATOR],
  execute: async (args) => {
    const recommended = (CONNECT_PLAN_PLANS as readonly unknown[]).includes(args.recommended)
      ? (args.recommended as ConnectPlanToolPlan)
      : undefined;
    const details: ConnectPlanToolDetails = { connectPlan: recommended ? { recommended } : {} };
    return { result: CONNECT_PLAN_TOOL_RESULT, details };
  },
};
