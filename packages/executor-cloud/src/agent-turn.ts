import type { CloudTurnAttemptPaths } from "@stella/contracts/cloud-turn-attempt";
import { claudeTaskStepIngester, resolveClaudeCodeToolSet } from "@stella/runtime/kernel/integrations/claude-code-native-tools.js";
import { constants as fsConstants, existsSync } from "node:fs";
import {
  chown,
  readFile,
  mkdir,
  open,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import type { AgentMessage } from "@stella/runtime/kernel/agent-core/types.js";
import {
  extractDriveLinkPaths,
  extractLocalFileLinkPaths,
} from "@stella/contracts/local-file-links";
import type { CloudExecutionSelection } from "@stella/contracts/agent-engine";
import {
  parseCloudAgentSystemPrompt,
  type CloudCliTurnRoleInput,
} from "@stella/contracts/cloud-orchestrator-cli";
import { createToolHost } from "@stella/runtime/kernel/tools/host.js";
import type { ToolContext } from "@stella/runtime/kernel/tools/host.js";
import {
  createClaudeCodeToolMcpHost,
  type ClaudeCodeToolMcpHost,
} from "@stella/runtime/kernel/integrations/claude-code-tool-mcp-host.js";
import { buildClaudeCodeNativeToolRuntimePrompt } from "@stella/runtime/kernel/integrations/claude-code-session-runtime.js";
import {
  type ToolMetadata,
  type ToolResult,
  type ToolUpdateCallback,
} from "@stella/runtime/kernel/tools/types.js";
import { openAgentInbox } from "./agent-inbox.js";
import {
  CLOUD_AGENT_MESSAGE_PATH,
  type CloudAgentMessageRequest,
  type CloudAgentMessageResponse,
} from "./cloud-agent-message-protocol.js";
import { createCloudUserAskHost } from "./cloud-user-ask.js";
import { createCloudSecureValueStore } from "./cloud-secure-values.js";
import { ensureFingerprints, storeFingerprints } from "./secure-value-fingerprints.js";
import {
  materializeDriveFiles,
  type DriveSyncResult,
} from "./drive-sync.js";
import { toDriveFile, type ProducedFileReport } from "./produced-files.js";
import { snapshotDriveTree, writeBackDrive } from "./drive-writeback.js";
import {
  buildGeneralAgentPrompt,
  driveHydrationNotice,
  type GeneralAgentPromptSkills,
} from "./general-agent-prompt.js";
import { cloudGeneralToolNames } from "./cloud-general-tools.js";
import {
  CLOUD_VIEW_PATH,
  type CloudViewDataRequest,
  type CloudViewDataResponse,
  type CloudViewLookupRequest,
  type CloudViewLookupResponse,
  type CloudViewRequest,
  type CloudViewResponse,
} from "./cloud-view-protocol.js";
import { CLOUD_ACTIVITY_PATH, type CloudStepsRequest, type CloudStepsResponse } from "./cloud-activity-protocol.js";
import { createBrokerConnectClient } from "./cloud-code-services.js";
import { createBrokerCloudBrowser } from "./cloud-browser-client.js";
import { CODE_TOOL_CLOUD_AGENT_DESCRIPTION } from "@stella/runtime/kernel/tools/defs/code-def.js";
import {
  REQUEST_SECURE_INPUT_CLOUD_DESCRIPTION,
  USE_SECURE_VALUE_CLOUD_DESCRIPTION,
  USE_SECURE_VALUE_CLOUD_PARAMETERS,
} from "@stella/runtime/kernel/tools/defs/secure-input.js";
import { CLOUD_AGENT_MOVE_TOOL, cloudAgentMoveTool, runCloudAgentMove } from "./cloud-agent-move.js";
import { cloudAgentBrief, cloudAgentHandoffTool, createCloudAgentHandoff } from "./cloud-agent-handoff.js";
import { CONTEXT_HANDOFF_TOOL } from "@stella/contracts/context-handoff";
import {
  CLOUD_AGENT_MESSAGE_TOOL,
  cloudAgentMessageTool,
  createCloudAgentMessenger,
} from "./cloud-agent-message.js";
import { WAKERS_MAX, isTeammateWaker, starterMessageSender, unansweredTeammates } from "@stella/contracts/agent-waiting";
import {
  finishedBefore,
  IDLE_STOP_NUDGE,
  idleWaitingFor,
  STARTER_REPLY_WAKER,
  silentEndReport,
} from "@stella/contracts/agent-messaging";
import {
  toolStateDir,
  worldDriveWorkspace,
  WORLD_ROOT,
} from "./workspace-paths.js";
import {
  pullWorldProjection,
  pushWorldProjection,
  renewableWorldAccess,
  type WorldSyncAccess,
} from "./world-sync.js";
import {
  CLOUD_WORLD_CAPABILITY_PATH,
  type CloudWorldCapabilityRequest,
  type CloudWorldCapabilityResponse,
} from "./cloud-world-capability-protocol.js";
import {
  cloudAgentProgressFromStream,
  cloudClaudeRoleProfile,
  nativeHistoryCursorFromMessages,
  nativeHistoryCursorFromRows,
  parseCloudClaudeAccountInput,
  runNativeAgentTurn,
  type CloudClaudeAccountInput,
} from "./native-agent-turn.js";
import { runOrchestratorTurn } from "./orchestrator-turn.js";
import {
  parseAuthoritativeAgentHistory,
  type AgentHistoryRow,
} from "./agent-history.js";
import {
  type TurnBrokerInput,
  type TurnBrokerTurnStateCheckpointReceipt,
} from "@stella/contracts/turn-credential-broker";
import {
  takeTurnBrokerHandoff,
  TurnCredentialBrokerClient,
} from "./turn-credential-broker.js";
import {
  assertCloudMountedDirectoryBoundary,
  assertToolOwnedDirectory,
  CLOUD_HOST_STATE,
  CLOUD_TOOL_PROCESS_IDENTITY,
  proveStrictCloudProcessIsolation,
} from "./cloud-process-isolation.js";
import { CLOUD_TOOL_HOME } from "@stella/contracts/cloud-tool-home";
import { cloudAgentToolContext } from "./cloud-tool-context.js";

import { markTurnStep } from "./turn-timing.js";
import { openClaudeKeeper } from "./claude-keeper-client.js";

export type AgentTurnInput = CloudCliTurnRoleInput & {
  kind: "agent";
  ownerId: string;
  ownerGeneration: string;
  conversationId: string;
  threadId: string;
  turnId: string;
  attemptGeneration: number;
  prompt: string;
  workspaceRestored: boolean;
  nativeStateIntegrityKey: string;
  nativeStatePreviousIntegrityKeys?: string[];
  rebuildNativeSession?: boolean;
  adoptedNativeSession?: { sessionId: string; cliVersion: string; hydrated?: true };
  turnBroker: TurnBrokerInput;
  world: WorldSyncAccess;
  claudeAccount?: CloudClaudeAccountInput;
  handoffAtTokens?: number;
  /**
   * Optional result fields the Worker that wrote this input accepts. An older Worker rejects a result with a field it
   * doesn't know, so after a Worker-only rollback a newer executor still running in a container must not send one.
   */
  resultFields?: string[];
  history?: AgentHistoryRow[];
  execution: CloudExecutionSelection;
  skills?: GeneralAgentPromptSkills;
};

/** As many admitted message ids as the owner settles from one receipt. */
const ADMITTED_RESULT_MAX = 200;

export type AgentTurnTerminalResult = {
  outcome?: "completed";
  ok: boolean;
  finalText: string;
  error?: string;
  waitingFor?: string;
  /**
   * What can wake it while it waits (its `waitingFor`, as the list it was written from), so the account can tell a
   * wait only on teammates' possible replies and wake it once none is at work. Sent only to a Worker that lists it.
   */
  wakers?: string[];
  /** A finished task's quiet later turn: it stays finished and no report is filed (`finishedAgainResultJson`). */
  finished?: true;
  /**
   * Ids of steered messages this attempt's model took in: the durable copy of the receipts sent as each one landed, so
   * one whose receipt didn't get through is still settled once, not offered again. Sent only to a Worker that lists it.
   */
  admitted?: string[];
  checkpointPolicy?: "preserve_prior" | "builder_fallback";
  usage: { inputTokens: number; outputTokens: number; llmCalls: number };
  checkpointMs?: number;
  turnStateCheckpoint?: TurnBrokerTurnStateCheckpointReceipt;
  builderFallback?: {
    historyCursor: string;
    messages: Array<{ ordinal: number; role: string; payloadJson: string }>;
    nativeCheckpoint?: Awaited<
      ReturnType<typeof runNativeAgentTurn>
    >["nativeStateCheckpoint"];
  };
};

export type AgentTurnResult = AgentTurnTerminalResult;

export { cloudGeneralToolNames };

export const createBuilderFallbackAgentTurnResult = (args: {
  finalText: string;
  notice?: string;
  error?: string;
  waitingFor?: string;
  finished?: true;
  usage: AgentTurnTerminalResult["usage"];
  historyCursor: string;
  messages: NonNullable<AgentTurnTerminalResult["builderFallback"]>["messages"];
  nativeCheckpoint?: NonNullable<
    AgentTurnTerminalResult["builderFallback"]
  >["nativeCheckpoint"];
}): AgentTurnTerminalResult => ({
  ok: !args.error,
  finalText:
    `${args.finalText || (args.error || args.waitingFor || args.finished ? "" : "The agent finished without a report.")}${args.waitingFor || args.finished ? "" : (args.notice ?? "")}`.trim(),
  ...(args.error ? { error: args.error } : {}),
  ...(!args.error && args.waitingFor ? { waitingFor: args.waitingFor } : {}),
  ...(!args.error && args.finished ? { finished: true as const } : {}),
  checkpointPolicy: "builder_fallback",
  usage: args.usage,
  builderFallback: {
    historyCursor: args.historyCursor,
    messages: args.messages,
    ...(args.nativeCheckpoint
      ? { nativeCheckpoint: args.nativeCheckpoint }
      : {}),
  },
});

export const prepareCloudToolFilesystem = async (args: {
  workspaceRoot: string;
  workspaceStateDir?: string;
  driveStateDir?: string;
  toolHome: string;
}): Promise<void> => {
  await assertCloudMountedDirectoryBoundary({
    workspaceRoot: args.workspaceRoot,
  });
  const ensureToolDirectory = async (target: string): Promise<void> => {
    let created = false;
    try {
      await mkdir(target, { mode: 0o700 });
      created = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const handle = await open(
      target,
      fsConstants.O_RDONLY |
        (fsConstants.O_DIRECTORY ?? 0) |
        (fsConstants.O_NOFOLLOW ?? 0),
    );
    try {
      const details = await handle.stat();
      if (!details.isDirectory()) {
        throw new Error("Cloud tool state must be a real directory.");
      }
      if (created) {
        await handle.chown(
          CLOUD_TOOL_PROCESS_IDENTITY.uid,
          CLOUD_TOOL_PROCESS_IDENTITY.gid,
        );
        await handle.chmod(0o700);
      } else if (
        details.uid === CLOUD_TOOL_PROCESS_IDENTITY.uid &&
        details.gid === CLOUD_TOOL_PROCESS_IDENTITY.gid
      ) {
        await handle.chmod(0o700);
      }
    } finally {
      await handle.close();
    }
    await assertToolOwnedDirectory(target, 0o700);
  };
  if (args.driveStateDir) {
    const driveRoot = path.dirname(args.driveStateDir);
    try {
      await mkdir(driveRoot, { mode: 0o750 });
      await chown(
        driveRoot,
        CLOUD_TOOL_PROCESS_IDENTITY.uid,
        CLOUD_TOOL_PROCESS_IDENTITY.gid,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  await ensureToolDirectory(args.toolHome);
  for (const target of new Set(
    [args.workspaceStateDir, args.driveStateDir].filter(
      (candidate): candidate is string =>
        typeof candidate === "string" && candidate !== args.toolHome,
    ),
  )) {
    await ensureToolDirectory(target);
  }
  await proveStrictCloudProcessIsolation();
};

export const commitTurnStateBeforeTranscript = async (args: {
  historyCursor: string;
  nativeCheckpoint?: Awaited<
    ReturnType<typeof runNativeAgentTurn>
  >["nativeStateCheckpoint"];
  broker: Pick<TurnCredentialBrokerClient, "commitTurnStateCheckpoint">;
  appendTranscript: () => Promise<void>;
}): Promise<TurnBrokerTurnStateCheckpointReceipt> => {
  const receipt = await args.broker.commitTurnStateCheckpoint({
    historyCursor: args.historyCursor,
    ...(args.nativeCheckpoint
      ? { nativeCheckpoint: args.nativeCheckpoint }
      : {}),
  });
  markTurnStep("turnStateCommitted");
  await args.appendTranscript();
  return receipt;
};

export const resolveOfficeBinPath = (): string | undefined => {
  const candidate =
    process.env.STELLA_OFFICE_BIN?.trim() ||
    fileURLToPath(
      new URL("../../stella-office/bin/stella-office.js", import.meta.url),
    );
  return existsSync(candidate) ? candidate : undefined;
};

export const CLOUD_GENERAL_PROMPT = (options: {
  body: string;
  threadId?: string;
  skills?: GeneralAgentPromptSkills;
}): string =>
  buildGeneralAgentPrompt(options.body, {
    ...(options.threadId ? { threadId: options.threadId } : {}),
    ...(options.skills ? { skills: options.skills } : {}),
  });

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

export const hydrateDriveForAgentTurn = async (
  options: Parameters<typeof materializeDriveFiles>[0],
  materialize: typeof materializeDriveFiles = materializeDriveFiles,
): Promise<DriveSyncResult> => {
  try {
    return await materialize(options);
  } catch (error) {
    throw new Error(
      `Drive hydration could not establish an authoritative workspace; refusing to run the agent against stale or incomplete files: ${asError(error).message}`,
      { cause: error },
    );
  }
};

export const runAgentTurn = (
  attempt: CloudTurnAttemptPaths,
): Effect.Effect<AgentTurnResult, Error> =>
  Effect.scoped(
    Effect.gen(function* () {
      const input = yield* Effect.tryPromise({
        try: async () => {
          const raw = await readFile(attempt.input, "utf8");
          await rm(attempt.input, { force: true });
          markTurnStep("inputRead");
          return JSON.parse(raw) as AgentTurnInput;
        },
        catch: asError,
      });
      const broker = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () =>
            new TurnCredentialBrokerClient(
              await takeTurnBrokerHandoff(input.turnBroker),
            ),
          catch: asError,
        }),
        (client) => Effect.sync(() => client.close()),
      );
      markTurnStep("brokerReady");
      if (input.role === "orchestrator") {
        return yield* Effect.promise(() =>
          runOrchestratorTurn({ input, broker, inbox: attempt.inbox }),
        );
      }
      const promptBody = parseCloudAgentSystemPrompt(input.systemPrompt);
      if (!promptBody) {
        return {
          ok: false,
          finalText: "",
          error:
            "Stella lost this agent's instructions before it could run. Try again.",
          usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0 },
          checkpointPolicy: "preserve_prior",
        };
      }
      if (input.execution.engine !== "anthropic") {
        return {
          ok: false,
          finalText: "",
          error:
            "This agent runs in its conversation, not in a container. Try again.",
          usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0 },
          checkpointPolicy: "preserve_prior",
        };
      }
      const nativeExecution = input.execution;
      const claudeAccount = parseCloudClaudeAccountInput(input.claudeAccount);
      if (!claudeAccount) {
        return {
          ok: false,
          finalText: "",
          error:
            "Stella couldn't validate this agent's managed model access. Try again.",
          usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0 },
          checkpointPolicy: "preserve_prior",
        };
      }
      try {
        parseAuthoritativeAgentHistory(input.history ?? []);
      } catch (error) {
        console.error(
          `authoritative agent history rejected: ${asError(error).message}`,
        );
        return {
          ok: false,
          finalText: "",
          error:
            "Stella couldn't validate this agent's conversation history. Try again.",
          usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0 },
          checkpointPolicy: "preserve_prior",
        };
      }
      if (!/^[0-9a-f]{64}$/.test(input.nativeStateIntegrityKey)) {
        return {
          ok: false,
          finalText: "",
          error:
            "Stella couldn't validate this agent's native session state. Try again.",
          usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0 },
          checkpointPolicy: "preserve_prior",
        };
      }
      const claudeKeeper = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const opening = openClaudeKeeper(input.threadId);
          opening.catch(() => undefined);
          return opening;
        }),
        (opening) =>
          Effect.promise(async () => {
            (await opening)?.close();
          }),
      );
      const workspaceRoot = WORLD_ROOT;
      const workspaceStateDir = toolStateDir(workspaceRoot);
      const driveWorkspace = worldDriveWorkspace(workspaceRoot);
      const toolHome = CLOUD_TOOL_HOME;
      const world = renewableWorldAccess(input.world, async () => {
        const response = await broker.postJson(CLOUD_WORLD_CAPABILITY_PATH, {
          turnId: input.turnId,
        } satisfies CloudWorldCapabilityRequest);
        if (!response.ok) {
          throw new Error(`the broker answered ${response.status}`);
        }
        const body = (await response.json()) as Partial<CloudWorldCapabilityResponse>;
        if (typeof body.capability !== "string" || !body.capability) {
          throw new Error("the broker returned no capability");
        }
        return body.capability;
      });
      markTurnStep("worldPullStarted");
      yield* Effect.tryPromise({
        try: () =>
          pullWorldProjection({ root: workspaceRoot, access: input.world }),
        catch: asError,
      });
      markTurnStep("worldPulled");
      yield* Effect.tryPromise({
        try: () =>
          prepareCloudToolFilesystem({
            workspaceRoot,
            workspaceStateDir,
            driveStateDir: driveWorkspace.stateDir,
            toolHome,
          }),
        catch: asError,
      });
      markTurnStep("toolFilesystemPrepared");
      const postJson = async (
        route: string,
        body: unknown,
      ): Promise<Response> => await broker.postJson(route, body);

      const fingerprintsKey = cloudClaudeRoleProfile({
        role: "agent",
        threadId: input.threadId,
        conversationId: input.conversationId,
      }).sessionKey;
      const secureValues = yield* Effect.tryPromise({
        try: () =>
          createCloudSecureValueStore({
            load: async () => (await ensureFingerprints(fingerprintsKey)).fingerprints,
            persist: (fingerprints) => storeFingerprints(fingerprintsKey, fingerprints),
          }),
        catch: asError,
      });
      markTurnStep("secureValuesReady");
      const cloudBrowser = createBrokerCloudBrowser({
        post: postJson,
        turnId: input.turnId,
      });
      const userAsks = yield* Effect.acquireRelease(
        Effect.sync(() =>
          createCloudUserAskHost({
            post: postJson,
            turnId: input.turnId,
            conversationId: input.conversationId,
            threadId: input.threadId,
            secureValues,
            commandScope: {
              identity: { ...CLOUD_TOOL_PROCESS_IDENTITY, home: workspaceRoot },
              workspaceRoot,
              toolHome,
            },
            browser: cloudBrowser,
          }),
        ),
        (host) =>
          Effect.promise(async () => {
            await host.cancelOpenAsks(
              "This agent stopped before you answered, so the question was withdrawn.",
            );
          }),
      );

      let eventChain: Promise<unknown> = Promise.resolve();
      const emitEvent = (kind: string, payload: unknown): void => {
        eventChain = eventChain
          .then(() =>
            postJson("/api/cloud/events", {
              turnId: input.turnId,
              attemptGeneration: input.attemptGeneration,
              sessionId: input.threadId,
              seq: "auto",
              kind,
              payload,
            }),
          )
          .catch((error) => {
            console.error(`event ${kind} failed: ${asError(error).message}`);
          });
      };

      const hydration = yield* Effect.promise(async () => {
        try {
          return {
            ok: true as const,
            value: await hydrateDriveForAgentTurn({
              turnId: input.turnId,
              prompt: input.prompt,
              workspaceRoot: driveWorkspace.root,
              workspaceRestored: input.workspaceRestored,
              stateDir: driveWorkspace.stateDir,
              owner: CLOUD_TOOL_PROCESS_IDENTITY,
              post: postJson,
              onProgress: (message) => emitEvent("progress", { message }),
            }),
          };
        } catch (error) {
          return { ok: false as const, error: asError(error) };
        }
      });
      if (!hydration.ok) {
        return {
          ok: false,
          finalText: "",
          error: hydration.error.message,
          usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0 },
          checkpointPolicy: "preserve_prior",
        };
      }
      const driveSync = hydration.value;
      markTurnStep("driveHydrated");
      const driveBefore = yield* Effect.promise(() =>
        snapshotDriveTree(driveWorkspace.root).catch(() => new Map()),
      );
      markTurnStep("driveSnapshotted");

      const officeBinPath = resolveOfficeBinPath();
      const cloudSystemPrompt = CLOUD_GENERAL_PROMPT({
        body: promptBody,
        threadId: input.threadId,
        ...(input.skills ? { skills: input.skills } : {}),
      });
      const turnContext = [driveHydrationNotice(driveSync), input.turnContext?.trim()]
        .filter((part): part is string => Boolean(part))
        .join("\n\n");
      const toolHost = yield* Effect.acquireRelease(
        Effect.sync(() =>
          createToolHost({
            stellaAppDir: workspaceRoot,
            stellaDataDir: CLOUD_HOST_STATE,
            recoverStaleSecrets: false,
            enableShellShims: false,
            allowCloudCode: true,
            cloudBrowser,
            codeConnectClient: createBrokerConnectClient({
              post: postJson,
              turnId: input.turnId,
            }),
            ...(officeBinPath ? { stellaOfficeBinPath: officeBinPath } : {}),
            askUser: userAsks.handlers.askUser,
            requestSecureInput: userAsks.handlers.requestSecureInput,
            useSecureValue: userAsks.handlers.useSecureValue,
            // A task's views go into the user's conversation (out of sight until Stella shows them) through the turn broker,
            // named for that chat rather than this task's own thread.
            viewConversationId: input.conversationId,
            publishView: async (view) => {
              const request: CloudViewRequest = { turnId: input.turnId, ...view };
              const response = await postJson(CLOUD_VIEW_PATH, request);
              const body = (await response.json().catch(() => null)) as CloudViewResponse | null;
              if (!body) return { error: `the chat didn't answer (${response.status})` };
              return body.ok ? { posted: body.posted } : { error: body.error };
            },
            // New data alone for a view: the turn broker puts it into the account's view index.
            setViewData: async ({ slug, data, createdAt }) => {
              const request: CloudViewDataRequest = { turnId: input.turnId, dataOnly: true, slug, data, createdAt };
              const response = await postJson(CLOUD_VIEW_PATH, request);
              const body = (await response.json().catch(() => null)) as CloudViewDataResponse | null;
              if (!body) throw new Error(`the chat didn't answer (${response.status})`);
              if (!body.ok) throw new Error(body.error);
              return { updated: body.updated, id: "", filePath: body.filePath, title: body.title, dataAt: body.dataAt };
            },
            // A view's newest version (its edits apply to it): the turn broker reads the account's view index.
            lookupView: async (_conversationId, slug) => {
              const request: CloudViewLookupRequest = { turnId: input.turnId, lookup: true, slug };
              const response = await postJson(CLOUD_VIEW_PATH, request);
              const body = (await response.json().catch(() => null)) as CloudViewLookupResponse | null;
              if (!body) throw new Error(`the chat didn't answer (${response.status})`);
              if (!body.ok) throw new Error(body.error);
              return body.view;
            },
            // A task's step checklist goes into the account (every device shows it) through the turn broker.
            // Its orchestrator-only `board` never runs here.
            activityWriter: {
              steps: async ({ ops }) => {
                const request: CloudStepsRequest = { turnId: input.turnId, ops };
                const response = await postJson(CLOUD_ACTIVITY_PATH, request);
                const body = (await response.json().catch(() => null)) as CloudStepsResponse | null;
                if (!body) throw new Error(`the chat didn't answer (${response.status})`);
                if (!body.ok) throw new Error(body.error);
                return { steps: body.steps };
              },
              board: async () => {
                throw new Error("The board is Stella's.");
              },
            },
            agentHistoryQuery: async (args) => {
              const response = await postJson("/api/cloud/history", { turnId: input.turnId, args });
              const body = (await response.json().catch(() => null)) as { ok?: boolean; result?: unknown; error?: string } | null;
              if (!response.ok || !body?.ok) {
                throw new Error(body?.error ?? `Your history is unavailable right now (${response.status}).`);
              }
              return body.result;
            },
            webSearch: async (query, options) => {
              const response = await postJson("/api/cloud/web-search", {
                query,
                category: options?.category,
              });
              if (!response.ok) {
                return { text: `WebSearch failed (${response.status}).` };
              }
              return (await response.json()) as {
                text: string;
                results?: Array<{
                  title: string;
                  url: string;
                  snippet: string;
                }>;
              };
            },
          }),
        ),
        (host) =>
          Effect.tryPromise({
            try: () => host.shutdown(),
            catch: asError,
          }).pipe(Effect.orDie),
      );

      markTurnStep("toolHostCreated");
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
      const context: ToolContext = cloudAgentToolContext({
        threadId: input.threadId,
        workspaceRoot,
        workspaceStateDir,
        toolHome,
        allowedToolNames: claudeToolSet.tools.map((tool) => tool.name),
      });
      const turnInputs: string[] = [input.prompt];
      // This turn's inputs and messages to other agents, in order, for finding unanswered teammates.
      const turnLog: unknown[] = [{ role: "user", content: input.prompt }];
      const messenger = createCloudAgentMessenger(postJson, input.turnId, turnLog);
      // Earlier turns' transcript, newest message first.
      const earlierHistory = (): unknown[] =>
        (input.history ?? []).toReversed().flatMap((row) => {
          try {
            return [JSON.parse(row.payloadJson) as unknown];
          } catch {
            return [];
          }
        });
      let nudged = false;
      let wakers: string[] = [];
      let finishedAgain = false;
      const handoff = createCloudAgentHandoff({
        model: nativeExecution.model,
        atTokens: input.handoffAtTokens ?? process.env.STELLA_HANDOFF_AT_TOKENS,
      });
      const history = input.history ?? [];
      const brief = cloudAgentBrief(history, input.prompt, history[0]?.seq === 1);
      const cloudToolMetadata = [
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
      const executeCloudTool = async (
        toolCallId: string,
        name: string,
        params: Record<string, unknown>,
        signal?: AbortSignal,
        onUpdate?: ToolUpdateCallback,
      ): Promise<ToolResult> => {
        markTurnStep("firstToolCall");
        if (name === CONTEXT_HANDOFF_TOOL) return handoff.run(params);
        if (handoff.pending()) {
          return { error: "You handed off, so nothing more runs in this context; end this turn now with no reply." };
        }
        if (name === CLOUD_AGENT_MOVE_TOOL) {
          return await runCloudAgentMove(postJson, input.turnId, params);
        }
        if (name === CLOUD_AGENT_MESSAGE_TOOL) {
          return await messenger.run(toolCallId, params);
        }
        const result = await toolHost.executeTool(
          name,
          params,
          { ...context, requestId: toolCallId },
          signal,
          onUpdate,
        );
        return result;
      };
      const claudeToolMcpHost: ClaudeCodeToolMcpHost =
        yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () =>
              createClaudeCodeToolMcpHost({
                tools: cloudToolMetadata,
                identityScope: `${input.threadId}:${input.turnId}`,
                allowLegacyImagePathReopen: false,
                getActiveTurn: () => ({
                  identityScope: `${input.threadId}:${input.turnId}`,
                  executeTool: (toolCallId, toolName, args, signal, onUpdate) =>
                    executeCloudTool(
                      toolCallId,
                      toolName,
                      args,
                      signal,
                      onUpdate,
                    ),
                }),
              }),
            catch: asError,
          }),
          (host) =>
            Effect.promise(async () => {
              await host.close().catch((error) => {
                console.error(
                  `Claude MCP finalizer failed: ${asError(error).message}`,
                );
              });
            }),
        );

      markTurnStep("mcpHostReady");
      const inbox = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => openAgentInbox(attempt.inbox),
          catch: asError,
        }),
        (opened) => Effect.promise(() => opened.close().catch(() => [])),
      );

      markTurnStep("inboxOpened");
      // Receipts for messages the model took in: the owner holds each steered message until its receipt, and offers it
      // again if this attempt ends without one. Each is sent as it lands and all are confirmed before the result.
      const admitted = new Set<string>();
      const unconfirmed = new Set<string>();
      const receipted = <T extends AgentTurnResult>(result: T): T =>
        admitted.size > 0 && input.resultFields?.includes("admitted") === true
          ? { ...result, admitted: [...admitted].slice(-ADMITTED_RESULT_MAX) }
          : result;
      let receipt: Promise<void> = Promise.resolve();
      const sendReceipts = (): Promise<void> => {
        receipt = receipt.then(async () => {
          const messageIds = [...unconfirmed];
          if (messageIds.length === 0) return;
          const request: CloudAgentMessageRequest = { turnId: input.turnId, admitted: messageIds };
          try {
            const response = await postJson(CLOUD_AGENT_MESSAGE_PATH, request);
            const body = (await response.json().catch(() => null)) as CloudAgentMessageResponse | null;
            if (response.ok && body?.ok) for (const id of messageIds) unconfirmed.delete(id);
          } catch (error) {
            console.error(`agent message receipt failed: ${asError(error).message}`);
          }
        });
        return receipt;
      };
      let llmCalls = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let checkpointMs = 0;
      let turnStateCheckpoint: TurnBrokerTurnStateCheckpointReceipt | undefined;
      let execution: { finalText: string; errorMessage?: string };
      let produced: AgentMessage[];
      let forceBuilderFallback = false;
      let nativeStateCheckpoint:
        | Awaited<
            ReturnType<typeof runNativeAgentTurn>
          >["nativeStateCheckpoint"]
        | undefined;
      const nativeOutcome = yield* Effect.promise(async () => {
        try {
          return {
            ok: true as const,
            value: await runNativeAgentTurn({
              profile: cloudClaudeRoleProfile({
                role: "agent",
                threadId: input.threadId,
                conversationId: input.conversationId,
                nativeTools: claudeToolSet.nativeTools,
              }),
              prompt: input.prompt,
              ...(turnContext ? { turnContext } : {}),
              systemPrompt: buildClaudeCodeNativeToolRuntimePrompt(
                cloudSystemPrompt,
                claudeToolSet.nativeTools,
              ),
              execution: nativeExecution,
              claudeAccount,
              claudeLogin: postJson,
              threadId: input.threadId,
              turnId: input.turnId,
              authoritativeHistoryCursor: nativeHistoryCursorFromRows(
                input.history ?? [],
              ),
              stateIntegrityKey: input.nativeStateIntegrityKey,
              previousStateIntegrityKeys: previousNativeStateIntegrityKeys(input),
              ...(input.rebuildNativeSession === true
                ? { recoveryHistory: input.history ?? [] }
                : {}),
              claudeToolHost: claudeToolMcpHost,
              onStreamEvent: (() => {
                const progress = cloudAgentProgressFromStream(emitEvent);
                // Claude's own TaskCreate / TaskUpdate / TodoWrite keep this task's step checklist.
                const steps = claudeTaskStepIngester((ops) => {
                  const request: CloudStepsRequest = { turnId: input.turnId, ops };
                  void postJson(CLOUD_ACTIVITY_PATH, request).catch(() => undefined);
                });
                return (event: Parameters<typeof progress>[0]) => {
                  progress(event);
                  steps(event);
                };
              })(),
              inbox: {
                take: async () => {
                  const taken = await inbox.take();
                  turnInputs.push(...taken.map(({ text }) => text));
                  turnLog.push(...taken.map(({ text }) => ({ role: "user", content: text })));
                  return taken;
                },
                close: async () => {
                  const late = await inbox.close();
                  turnInputs.push(...late.map(({ text }) => text));
                  turnLog.push(...late.map(({ text }) => ({ role: "user", content: text })));
                  return late;
                },
                reopen: () => inbox.reopen(),
                admit: ({ messageId }) => {
                  if (!messageId || admitted.has(messageId)) return;
                  admitted.add(messageId);
                  unconfirmed.add(messageId);
                  void sendReceipts();
                },
              },
              quietEnd: {
                done: () => messenger.report() !== undefined,
                nudge: async (live) => {
                  if (messenger.report() !== undefined || messenger.sentToStarter()) return undefined;
                  const teammates = () => unansweredTeammates([...turnLog].reverse().concat(earlierHistory()));
                  // Reminded once already: what can still wake it now decides between waiting and a silent end.
                  if (nudged) {
                    if (!live) wakers = (await messenger.wakers(teammates())).wakers;
                    return undefined;
                  }
                  if (live && !starterMessageSender(turnInputs)) return undefined;
                  const standing = await messenger.wakers(teammates());
                  wakers = standing.wakers;
                  // Already finished (its report is in) and nothing from its starter or the user this run (a teammate's
                  // note woke it): a quiet end owes nothing, and it stays finished, as on a computer. Unless this run
                  // started a helper or a schedule aimed at itself: that is a promised follow-up it waits for.
                  if (
                    !live &&
                    !standing.startedWork &&
                    input.resultFields?.includes("finished") === true &&
                    finishedBefore([...turnLog].reverse().concat(earlierHistory()))
                  ) {
                    finishedAgain = true;
                    return undefined;
                  }
                  // A helper of its own or a schedule aimed at it wakes it with their result: that is waiting, not a
                  // silent end, so no reminder. A teammate it messaged may answer too, but owes it nothing, so that
                  // possible reply doesn't stand in for the reminder.
                  if (wakers.some((waker) => !isTeammateWaker(waker))) return undefined;
                  nudged = true;
                  return IDLE_STOP_NUDGE;
                },
              },
              handoff: {
                controller: handoff,
                ...(brief ? { task: brief } : {}),
                turn: () => turnInputs.filter((text) => text !== brief),
              },
              ...(await claudeKeeper.then((client) => {
                markTurnStep("claudeKeeperReady");
                return client
                  ? {
                      keeper: {
                        client,
                        toolCatalogHash: claudeToolMcpHost.toolCatalogHash,
                      },
                    }
                  : {};
              })),
            }),
          };
        } catch (error) {
          return { ok: false as const, error: asError(error) };
        }
      });
      if (!nativeOutcome.ok) {
        forceBuilderFallback = true;
        execution = {
          finalText: "",
          errorMessage: nativeOutcome.error.message,
        };
        produced = [];
      } else {
        const native = nativeOutcome.value;
        let readinessError: Error | undefined;
        if (!native.error) {
          readinessError = yield* Effect.promise(async () => {
            try {
              await claudeToolMcpHost.waitForClientReady(undefined, 1_000);
              return undefined;
            } catch (error) {
              return asError(error);
            }
          });
        }
        llmCalls = native.usage.llmCalls;
        inputTokens = native.usage.inputTokens;
        outputTokens = native.usage.outputTokens;
        execution = {
          finalText: native.finalText.trim(),
          ...(native.error || readinessError
            ? { errorMessage: native.error ?? readinessError!.message }
            : {}),
        };
        produced = native.messages;
        nativeStateCheckpoint = native.nativeStateCheckpoint;
      }
      // Messages still in the inbox were never given to the model: without a receipt the owner offers them again.
      yield* Effect.promise(() => inbox.close().catch(() => []));
      yield* Effect.promise(async () => {
        // A receipt that failed is retried once; one still missing makes the owner offer that message again, which
        // can repeat it but never loses it.
        await sendReceipts();
        if (unconfirmed.size > 0) await sendReceipts();
      });
      markTurnStep("worldPushStarted");
      const executorBoundaryPushFailure = yield* Effect.promise(async () => {
        try {
          await pushWorldProjection({
            root: workspaceRoot,
            access: await world.fresh(),
          });
          return undefined;
        } catch (error) {
          return asError(error);
        } finally {
          markTurnStep("worldPushed");
        }
      });
      if (executorBoundaryPushFailure && !execution.errorMessage) {
        execution.errorMessage = executorBoundaryPushFailure.message;
      }
      if (produced.length === 0) {
        const timestamp = Date.now();
        produced = [
          {
            role: "user",
            content: [{ type: "text", text: input.prompt }],
            timestamp,
          },
          {
            role: "assistant",
            content: [
              {
                type: "text",
                text:
                  execution.finalText ||
                  execution.errorMessage ||
                  "The agent finished without a report.",
              },
            ],
            api: "stella-cloud",
            provider: input.execution.provider,
            model: input.execution.model,
            usage: {
              input: inputTokens,
              output: outputTokens,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: inputTokens + outputTokens,
              cost: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
              },
            },
            stopReason: execution.errorMessage ? "error" : "stop",
            ...(execution.errorMessage
              ? { errorMessage: execution.errorMessage }
              : {}),
            timestamp,
          },
        ] as AgentMessage[];
      }
      const eventFailure = yield* Effect.promise(async () => {
        try {
          await eventChain;
          return undefined;
        } catch (error) {
          return asError(error);
        }
      });
      if (eventFailure && !execution.errorMessage) {
        execution.errorMessage = eventFailure.message;
      }

      const outputs = yield* Effect.promise(
        async (): Promise<{
          files: ProducedFileReport[];
          stored: Set<string>;
          notice: string;
        }> => {
          try {
            const writeBack = await writeBackDrive({
              turnId: input.turnId,
              driveRoot: driveWorkspace.root,
              stateDir: driveWorkspace.stateDir,
              identity: { ...CLOUD_TOOL_PROCESS_IDENTITY, home: workspaceRoot },
              sync: driveSync,
              before: driveBefore,
              linked: messenger.sent().flatMap((text) => [
                ...extractLocalFileLinkPaths(text),
                ...extractDriveLinkPaths(text).map((drivePath) =>
                  path.join(driveWorkspace.root, drivePath),
                ),
              ]),
              post: postJson,
            });
            return {
              files: writeBack.files,
              stored: new Set(writeBack.files.map((file) => file.path)),
              notice: writeBack.notice,
            };
          } catch (failure) {
            console.error(
              `drive write-back failed: ${asError(failure).message}`,
            );
            return {
              files: [],
              stored: new Set<string>(),
              notice:
                "\n\nHeads up: saving this turn's drive changes failed, so they are only in this sandbox.",
            };
          }
        },
      );
      if (outputs.files.length > 0) {
        emitEvent("output_files", {
          files: outputs.files.map((file) => ({
            ...toDriveFile(file),
            stored: outputs.stored.has(file.path),
          })),
        });
        const outputEventFailure = yield* Effect.promise(async () => {
          try {
            await eventChain;
            return undefined;
          } catch (error) {
            return asError(error);
          }
        });
        if (outputEventFailure && !execution.errorMessage) {
          execution.errorMessage = outputEventFailure.message;
        }
      }

      const historyCursor = nativeHistoryCursorFromMessages(
        input.turnId,
        produced,
      );
      const transcriptRows = produced.map((message, ordinal) => ({
        ordinal,
        role: (message as { role: string }).role,
        payloadJson: JSON.stringify(message),
      }));

      const shutdownFailures = yield* Effect.promise(async () => {
        await cloudBrowser.checkpoint().catch(() => undefined);
        const results = await Promise.allSettled([
          toolHost.shutdown(),
          claudeToolMcpHost?.close() ?? Promise.resolve(),
          world.fresh().then((access) =>
            pushWorldProjection({ root: workspaceRoot, access }),
          ),
        ]);
        return results.flatMap((result) =>
          result.status === "rejected" ? [asError(result.reason)] : [],
        );
      });

      const ending = (): { finalText: string; waitingFor?: string; wakers?: string[]; finished?: true } =>
        execution.errorMessage
          ? { finalText: execution.finalText }
          : explicitEnding({
              report: messenger.report(),
              finishedAgain,
              nudged,
              sentToStarter: messenger.sentToStarter(),
              wakers,
              lastWords: lastAssistantText(produced) || execution.finalText,
            });
      if (forceBuilderFallback || shutdownFailures.length > 0) {
        const shutdownReason = shutdownFailures[0]?.message;
        const error =
          execution.errorMessage ||
          shutdownReason ||
          "The executor could not prove that every workspace writer stopped.";
        return receipted(createBuilderFallbackAgentTurnResult({
          finalText: execution.finalText,
          notice: outputs.notice,
          error,
          usage: { inputTokens, outputTokens, llmCalls },
          historyCursor,
          messages: transcriptRows,
          ...(nativeStateCheckpoint
            ? { nativeCheckpoint: nativeStateCheckpoint }
            : {}),
        }));
      }

      {
        const checkpointStarted = performance.now();
        const checkpointAttempt = yield* Effect.promise(async () => {
          try {
            return {
              receipt: await commitTurnStateBeforeTranscript({
                historyCursor,
                ...(nativeStateCheckpoint
                  ? { nativeCheckpoint: nativeStateCheckpoint }
                  : {}),
                broker,
                appendTranscript: async () => {
                  let response = await postJson("/api/cloud/messages", {
                    conversationId: input.threadId,
                    turnId: input.turnId,
                    messages: transcriptRows,
                  });
                  if (!response.ok) {
                    response = await postJson("/api/cloud/messages", {
                      conversationId: input.threadId,
                      turnId: input.turnId,
                      messages: transcriptRows,
                    });
                  }
                  if (!response.ok) {
                    throw new Error(
                      `Thread transcript persist failed (${response.status}).`,
                    );
                  }
                },
              }),
            } as const;
          } catch (error) {
            return { error: asError(error) } as const;
          }
        });
        checkpointMs = Math.round(performance.now() - checkpointStarted);
        if ("error" in checkpointAttempt) {
          return receipted(createBuilderFallbackAgentTurnResult({
            ...ending(),
            notice: outputs.notice,
            ...(execution.errorMessage
              ? { error: execution.errorMessage }
              : {}),
            usage: { inputTokens, outputTokens, llmCalls },
            historyCursor,
            messages: transcriptRows,
            ...(nativeStateCheckpoint
              ? { nativeCheckpoint: nativeStateCheckpoint }
              : {}),
          }));
        }
        turnStateCheckpoint = checkpointAttempt.receipt;
      }

      const error = execution.errorMessage;
      const ended = ending();
      return receipted({
        ok: !error,
        finalText: `${ended.finalText}${ended.waitingFor || ended.finished ? "" : outputs.notice}`.trim(),
        ...(error ? { error } : {}),
        ...(ended.waitingFor ? { waitingFor: ended.waitingFor } : {}),
        ...(ended.waitingFor && ended.wakers?.length && ended.wakers.length <= WAKERS_MAX && input.resultFields?.includes("wakers") === true ? { wakers: ended.wakers } : {}),
        ...(!error && ended.finished ? { finished: true as const } : {}),
        usage: { inputTokens, outputTokens, llmCalls },
        checkpointMs,
        ...(turnStateCheckpoint ? { turnStateCheckpoint } : {}),
      } satisfies AgentTurnResult);
    }),
  );

export const explicitEnding = (turn: {
  report: string | undefined;
  /** It had finished before this run, and this run's quiet end owes nothing: it stays finished, with no new report. */
  finishedAgain?: boolean;
  nudged: boolean;
  sentToStarter: boolean;
  wakers?: readonly string[];
  lastWords: string;
}): { finalText: string; waitingFor?: string; wakers?: string[]; finished?: true } => {
  if (turn.report !== undefined) return { finalText: turn.report };
  if (turn.finishedAgain) return { finalText: "", finished: true };
  // Reminded, it still sent nothing, and nothing can wake it (a teammate it is waiting on can): a silent end.
  if (turn.nudged && !turn.sentToStarter && (turn.wakers?.length ?? 0) === 0) return { finalText: silentEndReport(turn.lastWords) };
  const wakers = [...(turn.sentToStarter ? [STARTER_REPLY_WAKER] : []), ...(turn.wakers ?? [])];
  return { finalText: turn.lastWords, waitingFor: idleWaitingFor(wakers), wakers };
};


const lastAssistantText = (messages: readonly AgentMessage[]): string => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: string; content?: unknown };
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    const text = message.content
      .map((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text" ? String((part as { text?: unknown }).text ?? "") : ""))
      .join("")
      .trim();
    if (text) return text;
  }
  return "";
};

export const previousNativeStateIntegrityKeys = (input: {
  nativeStatePreviousIntegrityKeys?: unknown;
}): string[] =>
  Array.isArray(input.nativeStatePreviousIntegrityKeys)
    ? input.nativeStatePreviousIntegrityKeys.filter(
        (key): key is string =>
          typeof key === "string" && /^[0-9a-f]{64}$/.test(key),
      )
    : [];
