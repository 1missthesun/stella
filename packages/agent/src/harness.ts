import type { Context } from "@earendil-works/chord/context";
import type { ModelThinkingLevel, Models } from "@earendil-works/pi-ai";
import type { AgentLineage } from "@stella/contracts/agent-depth";
import type { AgentStopMiss, AgentStopResult } from "@stella/contracts/backend/agent-threads";
import {
  createRegistry,
  Harness,
  type Agent,
  type Extension,
  type HarnessOptions,
  type HarnessSettings,
  type ModelRef,
  type Registry,
  type Storage,
} from "@earendil-works/pi-durable";
import { CLI_ENGINE_EXTENSIONS, engineExtensionChange } from "./engine/selection.ts";
import { STELLA_PROVIDER_ID, stellaModelId } from "./provider/stella.ts";
import {
  stellaAgents,
  STELLA_AGENT_WAITING_EXTENSION,
  type AgentOrigin,
  type AgentSubtreeStop,
  type PlacedAgentResult,
  type PlacedAgentRun,
  type StellaAgentRecord,
  type StellaAgentsHost,
} from "./stella/agents.ts";
import { STELLA_CODING_EXTENSION, StellaCoding, StellaCodingFiles } from "./stella/coding.ts";
import type { StellaContextSources } from "./stella/context.ts";
import { STELLA_AGENT_TOOLS, stellaToolExtensions, type StellaToolHost } from "./stella/host-tools.ts";
import { stellaHandoffExtension } from "./stella/handoff.ts";
import { createImageBudget } from "./stella/image-budget.ts";
import { stellaPromptExtension } from "./stella/prompt-extension.ts";
import { simulateSafeguardBlocks } from "./stella/safeguard-simulation.ts";
import { summariesSurviveSafeguardBlocks } from "./stella/summary-fallback.ts";
import { createTurnLimits, type TurnLimits, type TurnLimitsOptions } from "./stella/turn-limits.ts";

const MODEL_REQUEST_TIMEOUT_MS = 30 * 60 * 1000;

export const STELLA_DEFAULT_ALIAS = "stella/default";

export const stellaModelRef = (agentType: "orchestrator" | "general", alias = STELLA_DEFAULT_ALIAS): ModelRef => ({
  provider: STELLA_PROVIDER_ID,
  modelId: stellaModelId(agentType, alias),
});

export const stellaHarnessSettings = (overrides: Partial<HarnessSettings> = {}): HarnessSettings => ({
  stream: { timeoutMs: MODEL_REQUEST_TIMEOUT_MS, maxRetries: 0 },
  retry: { enabled: true, maxRetries: 3, baseDelayMs: 2_000, maxAgentDelayMs: 60_000 },
  compaction: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000, backgroundTokens: 24_576 },
  ...overrides,
});

export const orchestratorAgent = (model: ModelRef) => ({
  model,
  tools: null,
  extensions: {
    remove: [StellaCoding, { name: STELLA_AGENT_TOOLS }, { name: STELLA_AGENT_WAITING_EXTENSION }],
    ...engineExtensionChange(model),
  },
});

export const offersAgentTools = (agent: Agent): boolean =>
  agent.extensions.some(
    (extension) =>
      extension.name === STELLA_CODING_EXTENSION ||
      extension.name === STELLA_AGENT_TOOLS ||
      extension.name === STELLA_AGENT_WAITING_EXTENSION,
  );

export type StellaHarnessOptions = {
  storage: Storage;
  models: Models;
  sources: StellaContextSources;
  agents: StellaAgentsHost;
  tools?: StellaToolHost;
  extensions?: readonly Extension[];
  env?: HarnessOptions["env"];
  settings?: HarnessSettings;
  simulateSafeguardBlocks?: boolean;
  hostShell?: boolean;
  turnLimits?: TurnLimitsOptions;
  handoffAtTokens?: number;
  onReport?: (error: unknown) => void;
};

export type OpenStellaHarness = {
  harness: Harness;
  registry: Registry;
  refreshTools(): void;
  turnLimits: TurnLimits;
  startAgent(
    args: {
      key: string;
      description: string;
      prompt: string;
      threadId?: string;
      origin?: AgentOrigin;
      model?: ModelRef;
      thinkingLevel?: ModelThinkingLevel;
      catchUp?: boolean;
      lineage?: AgentLineage;
    },
    context: Context,
  ): Promise<{ threadId: string; existing: boolean }>;
  markCatchUp(threadId: string, context: Context): Promise<void>;
  /** `stopKey` names this stop: every stop it sends on is named from it, so a stop asked again sends the same ones. */
  stopAgent(threadId: string, context: Context, stopKey?: string): Promise<AgentSubtreeStop | undefined>;
  agentStanding(
    threadId: string,
    context: Context,
  ): Promise<
    | {
        status: StellaAgentRecord["status"];
        stopped?: true;
        agentStatus: StellaAgentRecord["agentStatus"];
        attempt: number;
        lastText?: string;
        waitingFor?: string;
        error?: string;
      }
    | undefined
  >;
  recheckWaiting(threadId: string, context: Context): Promise<"told" | "live" | "unknown" | "not_waiting">;
  agentRecords(context: Context): Promise<StellaAgentRecord[]>;
  messageAgent(
    args: {
      key: string;
      threadId: string;
      message: string;
      fromOrchestrator?: boolean;
      report?: true;
      reportFrom?: string;
      note?: true;
      wake?: true;
    },
    context: Context,
  ): Promise<void>;
  runPlacedAgent(args: PlacedAgentRun, context: Context): Promise<PlacedAgentResult>;
  steerPlacedAgent(args: { key: string; agentKey: string; message: string }, context: Context): Promise<boolean>;
  /** Clears the wait left on tasks that had already finished; returns them so the cloud's record can follow. */
  settleFinishedWaits(context: Context): Promise<Array<{ threadId: string; attempt: number; parentThreadId?: string }>>;
};

export async function openStellaHarness(options: StellaHarnessOptions, context: Context): Promise<OpenStellaHarness> {
  const registry = createRegistry();
  const imageBudget = createImageBudget();
  registry.install(stellaPromptExtension(options.sources, imageBudget.hook));
  const agents = stellaAgents(options.agents);
  registry.install(agents.extension);
  registry.install(agents.waitingExtension);
  registry.install(options.hostShell ? StellaCodingFiles : StellaCoding);
  const runningCommands = options.agents.runningCommands?.bind(options.agents);
  const report = options.onReport ?? ((error: unknown) => console.error("[stella-agent]", error));
  const handoff = stellaHandoffExtension({
    ...(runningCommands ? { runningCommands } : {}),
    ...(options.handoffAtTokens !== undefined ? { atTokens: options.handoffAtTokens } : {}),
    report,
  });
  registry.install(handoff.extension);
  const refreshTools = () => {
    for (const extension of stellaToolExtensions(options.tools)) registry.install(extension);
  };
  refreshTools();
  for (const extension of options.extensions ?? []) registry.install(extension);
  const turnLimits = createTurnLimits(options.turnLimits ?? {}, report);
  registry.install(turnLimits.extension);
  const base = options.settings ?? stellaHarnessSettings();
  const settings: HarnessSettings = {
    ...base,
    get extensions() {
      return (base.extensions ?? registry.snapshot().installed()).filter(
        (extension) => !CLI_ENGINE_EXTENSIONS.has(extension.name),
      );
    },
  };
  const harness = await Harness.open(
    options.storage,
    {
      models: turnLimits.models(
        summariesSurviveSafeguardBlocks(
          imageBudget.models(options.simulateSafeguardBlocks ? simulateSafeguardBlocks(options.models) : options.models),
        ),
      ),
      registry,
      settings,
      ...(options.env ? { env: options.env } : {}),
      onReport: report,
    },
    context,
  );
  imageBudget.bind(harness);
  handoff.bind(harness, settings);
  agents.bind(harness);
  return {
    harness,
    registry,
    refreshTools,
    turnLimits,
    startAgent: (args, startContext) => agents.startAgent(harness, args, startContext),
    agentRecords: (recordsContext) => agents.agentRecords(harness, recordsContext),
    messageAgent: (args, messageContext) => agents.messageAgent(harness, args, messageContext),
    stopAgent: (threadId, stopContext, stopKey) => agents.stopAgentByThread(harness, threadId, stopContext, stopKey),
    agentStanding: (threadId, standingContext) => agents.agentStanding(harness, threadId, standingContext),
    recheckWaiting: (threadId, recheckContext) => agents.recheckWaiting(harness, threadId, recheckContext),
    runPlacedAgent: (args, runContext) => agents.runPlacedAgent(harness, args, runContext),
    steerPlacedAgent: (args, steerContext) => agents.steerPlacedAgent(harness, args, steerContext),
    markCatchUp: (threadId, markContext) => agents.markCatchUp(harness, threadId, markContext),
    settleFinishedWaits: (settleContext) => agents.settleFinishedWaits(harness, settleContext),
  };
}
