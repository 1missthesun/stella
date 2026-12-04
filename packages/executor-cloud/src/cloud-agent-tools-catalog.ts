import { resolveClaudeCodeToolSet } from "@stella/runtime/kernel/integrations/claude-code-native-tools.js";
import type { ToolHost } from "@stella/runtime/kernel/tools/host.js";
import type { ToolMetadata } from "@stella/runtime/kernel/tools/types.js";
import { CODE_TOOL_CLOUD_AGENT_DESCRIPTION } from "@stella/runtime/kernel/tools/defs/code-def.js";
import {
  REQUEST_SECURE_INPUT_CLOUD_DESCRIPTION,
  USE_SECURE_VALUE_CLOUD_DESCRIPTION,
  USE_SECURE_VALUE_CLOUD_PARAMETERS,
} from "@stella/runtime/kernel/tools/defs/secure-input.js";
import { cloudGeneralToolNames } from "./cloud-general-tools.js";
import { cloudAgentMoveTool } from "./cloud-agent-move.js";
import { cloudAgentMessageTool } from "./cloud-agent-message.js";
import { cloudAgentHandoffTool } from "./cloud-agent-handoff.js";

/**
 * Resolves the exact Claude Code tool set and MCP metadata shared by both live
 * cloud agent turns (`agent-turn.ts`) and spare prewarming (`prewarm-claude-keeper.ts`)
 * so `toolCatalogHash`, `claudeToolNames`, and `nativeTools` are byte-for-byte identical.
 */
export const resolveCloudAgentToolCatalog = (
  toolHost: Pick<ToolHost, "getToolCatalog">,
) => {
  const byName = new Map(
    toolHost
      .getToolCatalog("general", { agentEngine: "claude_code_local" })
      .map((tool) => [tool.name, tool]),
  );
  const claudeToolSet = resolveClaudeCodeToolSet({
    role: "worker",
    catalog: cloudGeneralToolNames()
      .map((name) => byName.get(name))
      .filter((tool): tool is ToolMetadata => Boolean(tool)),
    builtinsOff: false,
  });
  const cloudToolMetadata: ToolMetadata[] = [
    ...claudeToolSet.tools.map((tool) =>
      tool.name === "code"
        ? { ...tool, description: CODE_TOOL_CLOUD_AGENT_DESCRIPTION }
        : tool.name === "request_secure_input"
          ? { ...tool, description: REQUEST_SECURE_INPUT_CLOUD_DESCRIPTION }
          : tool.name === "use_secure_value"
            ? {
                ...tool,
                description: USE_SECURE_VALUE_CLOUD_DESCRIPTION,
                parameters: USE_SECURE_VALUE_CLOUD_PARAMETERS as ToolMetadata["parameters"],
              }
            : tool,
    ),
    cloudAgentMoveTool,
    cloudAgentMessageTool,
    cloudAgentHandoffTool,
  ];
  return { claudeToolSet, cloudToolMetadata };
};
