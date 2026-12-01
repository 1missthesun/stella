import { AGENT_IDS } from "@stella/contracts/agent-runtime";
import { ORCHESTRATOR_CODE_ONLY_TOOLS } from "@stella/contracts/code-nested-tools";
import {
  collectVisibleDemotedTools,
  executeModelToolCall,
} from "../agent-runtime/tool-adapters.js";
import type { AgentToolResult } from "../agent-core/types.js";
import { buildDemotedCodeSuffix } from "../tools/code-catalog.js";
import { CODE_TOOL_NAME, toolRequiresExplicitApproval } from "../tools/code-tool.js";
import { CODE_TOOL_ORCHESTRATOR_DESCRIPTION } from "../tools/defs/code-def.js";
import type { ToolMetadata } from "../tools/types.js";
import { resolveAgent, resolveAgentModelRoute } from "./context.js";
import type { RunnerContext } from "./types.js";

const HARNESS_TOOL_NAMES = new Set([
  "spawn_agent",
  "send_message",
  "stop_agent",
  "agent_status",
  "exec_command",
  "apply_patch",
  "Write",
  "Edit",
  "Grep",
  "multi_tool_use_parallel",
  "NoResponse",
  "node_repl",
  "switch_to",
  "switch_destination",
]);

export type PiToolAgentType = "orchestrator" | "general";

export type PiToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  replay?: "safe" | "keyed" | "unsafe";
  codeOnly?: { searchTerms?: readonly string[] };
  /** With all tools in `code`: reached only there. */
  allToolsCodeOnly?: boolean;
  /** The runtime's copy of a tool the harness offers itself: never offered on its own, only inside all-tools `code`. */
  harnessCopy?: boolean;
  /** `code`'s description when all tools are in it. */
  allToolsDescription?: string;
};

export type PiToolCall = {
  agentType: PiToolAgentType;
  name: string;
  callId: string;
  args: Record<string, unknown>;
  conversationId: string;
  agentId?: string;
  cwd?: string;
  withheld?: readonly string[];
  /** The call runs on a model with every tool inside `code`. */
  allTools?: boolean;
  signal?: AbortSignal;
  onHeld?: (held: boolean) => void;
};

export type RunnerPiTools = {
  specs: (agentType: PiToolAgentType) => PiToolSpec[];
  run: (call: PiToolCall) => Promise<AgentToolResult<unknown>>;
  shellEnvironment: (owner: { conversationId: string; agentId?: string; cwd: string }) => Record<string, string>;
  agentBrowserStarted: (agentId: string) => void;
  agentBrowserEnded: (agentId: string, keepTabs: boolean, report?: string) => void;
  releaseAgentComputerUse: (agentId: string) => Promise<void>;
  cliBridgeSocketPath?: string;
};

const offeredTools = (
  context: RunnerContext,
  agentType: PiToolAgentType,
  runnable = false,
  allTools = false,
): ToolMetadata[] => {
  const allowed = new Set(resolveAgent(context, agentType)?.toolsAllowlist ?? []);
  const catalog = context.toolHost.getToolCatalog(agentType);
  const demoted = new Set(
    collectVisibleDemotedTools(catalog, undefined).map((tool) => tool.name),
  );
  return catalog.filter(
    (tool) =>
      !harnessOwned(tool.name, allTools) &&
      !(agentType === "general" && tool.name === "Read" && !runnable && !allTools) &&
      (demoted.has(tool.name) || (!tool.demoted && allowed.has(tool.name))),
  );
};

/** Coding tools the harness offers on its own, which move into `code` when all tools are there. */
const HARNESS_CODING_TOOL_NAMES = new Set(["exec_command", "apply_patch", "Write", "Edit", "Grep"]);

const harnessOwned = (name: string, allTools: boolean): boolean =>
  HARNESS_TOOL_NAMES.has(name) && !(allTools && HARNESS_CODING_TOOL_NAMES.has(name));

const runIdFor = (owner: string) => `pi-${owner.replace(/[^A-Za-z0-9_-]/g, "_")}`;

const codeOnly = (agentType: PiToolAgentType, tool: ToolMetadata, allTools = false): boolean =>
  tool.name !== CODE_TOOL_NAME &&
  (allTools ||
    Boolean(tool.demoted || (agentType === "orchestrator" && ORCHESTRATOR_CODE_ONLY_TOOLS.has(tool.name)))) &&
  !toolRequiresExplicitApproval(tool.approval);

export const createRunnerPiTools = (context: RunnerContext): RunnerPiTools => ({
  ...(context.cliBridgeSocketPath ? { cliBridgeSocketPath: context.cliBridgeSocketPath } : {}),
  shellEnvironment: ({ conversationId, agentId, cwd }) =>
    context.toolHost.buildAgentShellEnvironment(
      {
        executionHost: "device",
        conversationId,
        deviceId: context.deviceId,
        requestId: runIdFor(agentId ?? conversationId),
        runId: runIdFor(agentId ?? conversationId),
        agentType: agentId ? AGENT_IDS.GENERAL : AGENT_IDS.ORCHESTRATOR,
        stellaAppDir: context.stellaAppDir,
        stellaDataDir: context.stellaDataDir,
        agentWorkingDirectory: cwd,
        ...(agentId ? { agentId } : {}),
      },
      cwd,
    ),
  agentBrowserStarted: (agentId) => context.toolHost.browserTaskStarted(agentId),
  agentBrowserEnded: (agentId, keepTabs, report) =>
    context.toolHost.browserTaskEnded(agentId, keepTabs, report),
  releaseAgentComputerUse: async (agentId) => {
    await context.toolHost.releaseAgentComputerSessions(agentId);
  },
  // Each spec says where its tool goes both ways, so the harness picks per request from the conversation's model:
  // today's split (demoted tools inside `code`) or every tool inside `code`.
  specs: (agentType) => {
    const offered = offeredTools(context, agentType);
    const offeredNames = new Set(offered.map((tool) => tool.name));
    const all = offeredTools(context, agentType, false, true);
    const inCode = offered.filter((tool) => codeOnly(agentType, tool));
    const inAllCode = all.filter((tool) => codeOnly(agentType, tool, true));
    return all.map((tool) => {
      const base = agentType === "orchestrator" ? CODE_TOOL_ORCHESTRATOR_DESCRIPTION : tool.description;
      return {
        name: tool.name,
        description: tool.name === CODE_TOOL_NAME ? `${base}${buildDemotedCodeSuffix(inCode)}` : tool.description,
        parameters: tool.parameters,
        ...(tool.replay ? { replay: tool.replay } : {}),
        ...(codeOnly(agentType, tool)
          ? { codeOnly: { ...(tool.demoted?.searchTerms ? { searchTerms: tool.demoted.searchTerms } : {}) } }
          : {}),
        ...(codeOnly(agentType, tool, true) ? { allToolsCodeOnly: true } : {}),
        ...(offeredNames.has(tool.name) ? {} : { harnessCopy: true }),
        ...(tool.name === CODE_TOOL_NAME
          ? { allToolsDescription: `${base}${buildDemotedCodeSuffix(inAllCode, { allTools: true })}` }
          : {}),
      };
    });
  },
  run: async (call) => {
    const offered = offeredTools(context, call.agentType, true, call.allTools === true);
    if (!offered.some((tool) => tool.name === call.name)) {
      return {
        content: [{ type: "text", text: `${call.name} is not available here.` }],
        details: undefined,
        isError: true,
      } as AgentToolResult<unknown>;
    }
    const agentType =
      call.agentType === "orchestrator" ? AGENT_IDS.ORCHESTRATOR : AGENT_IDS.GENERAL;
    const model = await resolveAgentModelRoute(context, agentType)
      .then(({ resolvedLlm }) => resolvedLlm.model)
      .catch(() => undefined);
    return await executeModelToolCall(
      {
        executionHost: "device",
        runId: runIdFor(call.agentId ?? call.conversationId),
        conversationId: call.conversationId,
        storageMode: "local",
        agentType,
        ...(call.agentId ? { agentId: call.agentId } : {}),
        ...(call.cwd ? { agentWorkingDirectory: call.cwd } : {}),
        deviceId: context.deviceId,
        stellaAppDir: context.stellaAppDir,
        stellaDataDir: context.stellaDataDir,
        store: context.runtimeStore,
        toolExecutor: async (toolName, toolArgs, toolContext, signal, onUpdate, onHeld) =>
          await context.toolHost.executeTool(toolName, toolArgs, toolContext, signal, onUpdate, onHeld),
        hookEmitter: context.hookEmitter,
        allowedToolNames: offered
          .map((tool) => tool.name)
          .filter((name) => !call.withheld?.includes(name)),
        ...(model
          ? { imageCapTarget: { provider: model.provider, api: model.api, modelId: model.id } }
          : {}),
      },
      {
        toolName: call.name,
        toolCallId: call.callId,
        params: call.args,
        ...(call.signal ? { signal: call.signal } : {}),
        ...(call.onHeld ? { onHeld: call.onHeld } : {}),
      },
    );
  },
});
