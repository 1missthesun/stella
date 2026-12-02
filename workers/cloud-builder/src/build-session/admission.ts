import { CLOUD_SANDBOX_SUBSCRIPTION_REQUIRED_MESSAGE } from "@stella/contracts/backend/billing";
import type { ManagedModelAudience } from "@stella/contracts/gateway/capability";
import type {
  OwnerEvent,
  ThreadSpawnedEvent,
  TurnStartedEvent,
} from "@stella/contracts/turn-plane/owner-events";
import type { OwnerSnapshot } from "@stella/contracts/turn-plane/owner-snapshot";
import {
  TURN_PLANE_PROTOCOL,
  type CloudAgentTurnStartRequest,
  type CloudAgentTurnStartResponse,
  type CloudTurnSource,
} from "@stella/contracts/turn-plane/turn-start";

import type { ExactTurnCancellation } from "../execution-placement-turn-cancellation.js";
import {
  snapshotAllowsCloudSandbox,
  executionUnavailableMessage,
  snapshotAllowsExecution,
} from "../owner-gate.js";
import {
  startTurnExecution,
  type TurnExecution,
  type TurnExecutionContext,
} from "../turn-cancellation.js";
import { agentSandboxId } from "../workspace.js";
import { claimAgentSpare, orchestratorContainer, settleAgentSpareClaim } from "./session-sandbox.js";
import type { BuildSessionInternals } from "./host.js";
import { AgentTurnAuthorityLostError } from "./shared/errors.js";
import {
  AGENT_RECOVERY_PENDING_KEY,
  AGENT_THREAD_SANDBOX_KEY,
  AGENT_TURN_HEARTBEAT_MS,
  AGENT_WATCHDOG_DEADLINE_KEY,
  agentLivenessWindowMs,
  agentRecoveryIdentity,
  CLOUD_TURN_SOURCES,
  OWNER_GATE_REFUSAL_STATUS,
  agentExecutionMarkerKey,
  builderFallbackTranscriptKey,
  errorMessage,
  durableTurnRecord,
  exactTurnIdentityMatches,
  json,
  log,
} from "./shared/keys.js";
import { storeOrchestratorCliSpec } from "../orchestrator-cli-turn-store.js";
import type {
  AgentExecutionMarker,
  BuilderFallbackTranscript,
  PendingTerminal,
  TurnRequest,
} from "./shared/types.js";

export type AdmissionHost = Pick<
  BuildSessionInternals,
  | "ctx"
  | "env"
  | "agentTurnExecutions"
  | "builderFallbackRecoveries"

  | "exactTurnCancellations"
  | "acknowledgeExactAgentTurnCancellation"
  | "agentTurnAccepted"
  | "deleteTurnStoragePreservingExactCancellations"
  | "deliverTerminal"
  | "deliverOwnerEventsDurable"
  | "exactAgentExecutionMarker"
  | "mutateExactTurn"
  | "ownerEventBase"
  | "ownerGateFor"
  | "ownsExactTurn"
  | "quiesceCurrentAgentSession"
  | "redeliverOrphan"
  | "releaseOwnerGate"
  | "runAdoptedAgentTurn"
  | "runRestartedAgentTurn"
  | "runAgentTurn"
  | "runContainerAgentTurn"
  | "startAgentTurn"
  | "terminateCurrentAgentSession"
  | "trackTurn"
  | "unregisterTurn"
>;

export const turnRequestFromAgentStart = (
  start: CloudAgentTurnStartRequest,
): TurnRequest => ({
  kind: "agent",
  ownerId: start.ownerId,
  ownerGeneration: start.ownerGeneration,
  appId: "agent",
  conversationId: start.conversationId,
  threadId: start.threadId,
  agentDepth: start.agentDepth,
  turnId: start.turnId ?? crypto.randomUUID(),
  attemptGeneration: start.attemptGeneration,
  prompt: start.prompt,
  description: start.description,
  execution: start.execution,
  audience: start.audience as ManagedModelAudience,
  budgetMicroCents: start.budgetMicroCents,
  source: start.source,
  ...(start.clientMsgId ? { clientMsgId: start.clientMsgId } : {}),
  ...(start.parentTurnId ? { parentTurnId: start.parentTurnId } : {}),
  ...(start.parentThreadId ? { parentThreadId: start.parentThreadId } : {}),
  ...(start.originDeviceId ? { originDeviceId: start.originDeviceId } : {}),
  ...(start.originConversationId
    ? { originConversationId: start.originConversationId }
    : {}),
  ...(start.workspace === "large" ? { workspace: "large" as const } : {}),
  ...(start.agentRole === "orchestrator" && start.orchestratorCli
    ? { agentRole: start.agentRole, orchestratorCli: start.orchestratorCli }
    : {}),
});

export const startAgentTurn = (
  host: AdmissionHost,
  turn: TurnRequest,
  sandboxId: string | undefined,
): Promise<void> => {
  const existing = host.agentTurnExecutions.get(turn.turnId);
  if (existing) return existing.settled;
  const execution = startTurnExecution({
    work: (context) => host.runAgentTurn(turn, sandboxId, context),
    ...executionHooks(host, turn),
  });
  return trackAgentExecution(host, turn, execution);
};

const executionHooks = (host: AdmissionHost, turn: TurnRequest) => ({
  onInterrupt: () =>
    host.builderFallbackRecoveries.has(turn.turnId)
      ? host.quiesceCurrentAgentSession(turn)
      : host.terminateCurrentAgentSession(turn),
  // createSession() may ignore AbortSignal and resolve after the immediate destroy.
  afterInterrupt: () =>
    host.builderFallbackRecoveries.has(turn.turnId)
      ? host.quiesceCurrentAgentSession(turn)
      : host.terminateCurrentAgentSession(turn),
});

const trackAgentExecution = (
  host: AdmissionHost,
  turn: TurnRequest,
  execution: TurnExecution<void>,
): Promise<void> => {
  host.agentTurnExecutions.set(turn.turnId, execution);
  const tracked = host.trackTurn(turn.turnId, execution.settled);
  const clear = () => {
    if (host.agentTurnExecutions.get(turn.turnId) === execution) {
      host.agentTurnExecutions.delete(turn.turnId);
    }
  };
  void tracked.then(clear, clear);
  return tracked;
};

/**
 * A fresh instance (a deploy, or a reset) holds no in-memory execution for a turn
 * whose executor may still be running in its container. It takes that executor
 * back before serving anything, so the executor's broker calls stay answered and
 * the turn finishes through the same result path. Runs inside the constructor's
 * blockConcurrencyWhile: storage reads only, no remote calls.
 */
export const adoptRunningAgentTurn = async (
  host: AdmissionHost,
): Promise<void> => {
  const [turn, terminal, pendingTerminal, recoveryPending] = await Promise.all([
    host.ctx.storage.get<TurnRequest>("turn"),
    host.ctx.storage.get<boolean>("terminal"),
    host.ctx.storage.get<PendingTerminal>("pendingTerminal"),
    host.ctx.storage.get<string>(AGENT_RECOVERY_PENDING_KEY),
  ]);
  if (
    !turn ||
    turn.kind !== "agent" ||
    !turn.threadId ||
    !turn.turnBrokerRoute ||
    !Number.isSafeInteger(turn.attemptGeneration) ||
    terminal === true ||
    pendingTerminal ||
    recoveryPending === agentRecoveryIdentity(turn) ||
    (turn.agentRole !== "orchestrator" && turn.execution?.engine === "stella") ||
    host.agentTurnExecutions.has(turn.turnId)
  ) {
    return;
  }
  const [marker, fallbackJournal] = await Promise.all([
    host.exactAgentExecutionMarker(turn).catch(() => undefined),
    host.ctx.storage.get<BuilderFallbackTranscript>(
      builderFallbackTranscriptKey(turn.turnId, turn.attemptGeneration!),
    ),
  ]);
  if (fallbackJournal) return;
  if (!marker) {
    const [sandboxId, watchdogDeadlineAt] = await Promise.all([
      host.ctx.storage.get<string>("sandboxId"),
      host.ctx.storage.get<number>(AGENT_WATCHDOG_DEADLINE_KEY),
    ]);
    if (
      !sandboxId ||
      typeof watchdogDeadlineAt !== "number" ||
      watchdogDeadlineAt <= Date.now()
    ) {
      return;
    }
    // No executor was recorded. The session may have restarted between starting it
    // and recording it, so the restart takes back one that is running and sets the
    // turn up again only when none started.
    log("info", "agent_turn_setup_restarted", {
      turnId: turn.turnId,
      threadId: turn.threadId,
      attemptGeneration: turn.attemptGeneration,
    });
    const restarted = startTurnExecution({
      work: (context) => host.runRestartedAgentTurn(turn, sandboxId, context),
      ...executionHooks(host, turn),
    });
    host.ctx.waitUntil(
      trackAgentExecution(host, turn, restarted).catch(() => undefined),
    );
    return;
  }
  log("info", "agent_turn_adoption_started", {
    turnId: turn.turnId,
    threadId: turn.threadId,
    attemptGeneration: turn.attemptGeneration,
  });
  const execution = startTurnExecution({
    work: (context) => host.runAdoptedAgentTurn(turn, marker, context),
    ...executionHooks(host, turn),
  });
  host.ctx.waitUntil(
    trackAgentExecution(host, turn, execution).catch(() => undefined),
  );
};

export const admitAgentTurnThroughOwnerGate = async (
  host: AdmissionHost,
  turn: TurnRequest,
): Promise<
  { ok: true; snapshot: OwnerSnapshot } | { ok: false; response: Response }
> => {
  const gate = host.ownerGateFor(turn.ownerId);
  let snapshot: OwnerSnapshot;
  if (turn.gateAdmittedByCaller) {
    try {
      snapshot = await gate.snapshot();
    } catch (error) {
      log("error", "agent_turn_snapshot_unavailable", {
        turnId: turn.turnId,
        threadId: turn.threadId,
        message: errorMessage(error),
      });
      return {
        ok: false,
        response: json(
          {
            error: "Stella can't check your plan right now. Try again shortly.",
          },
          503,
        ),
      };
    }
    if (snapshot.ownerGeneration !== turn.ownerGeneration) {
      return {
        ok: false,
        response: json(
          { error: "This cloud owner generation is no longer current." },
          409,
        ),
      };
    }
    if (snapshot.enforcement?.status === "suspended") {
      return {
        ok: false,
        response: Response.json(
          {
            error: "This account can't use Stella's cloud right now.",
            code: "owner_suspended",
            retryable: false,
          },
          { status: 403, headers: { "cache-control": "no-store" } },
        ),
      };
    }
    if (!snapshot.writable) {
      return {
        ok: false,
        response: json(
          { error: "This account's cloud data is no longer available." },
          410,
        ),
      };
    }
    if (!snapshotAllowsCloudSandbox(snapshot)) {
      return {
        ok: false,
        response: Response.json(
          {
            error: CLOUD_SANDBOX_SUBSCRIPTION_REQUIRED_MESSAGE,
            code: "subscription_required",
            retryable: false,
          },
          { status: 403, headers: { "cache-control": "no-store" } },
        ),
      };
    }
  } else {
    const admission = await gate.admit({
      lane: "agent",
      turnId: turn.turnId,
      conversationId: turn.conversationId ?? "",
      expectedGeneration: turn.ownerGeneration,
    });
    if (!admission.ok) {
      return {
        ok: false,
        response: Response.json(
          {
            error: admission.message,
            code: admission.code,
            retryable: admission.retryable,
            ...(admission.retryAfterMs !== undefined
              ? { retryAfterMs: admission.retryAfterMs }
              : {}),
          },
          {
            status: OWNER_GATE_REFUSAL_STATUS[admission.code],
            headers: { "cache-control": "no-store" },
          },
        ),
      };
    }
    snapshot = admission.snapshot;
  }
  if (
    turn.execution &&
    !snapshotAllowsExecution(snapshot, turn.execution)
  ) {
    if (!turn.gateAdmittedByCaller) await host.releaseOwnerGate(turn);
    return {
      ok: false,
      response: json(
        {
          error: executionUnavailableMessage(turn.execution),
        },
        409,
      ),
    };
  }
  turn.audience = snapshot.allowance.audience;
  turn.budgetMicroCents = snapshot.allowance.budgetMicroCents;
  return { ok: true, snapshot };
};

export const agentTurnAccepted = (
  host: AdmissionHost,
  turn: TurnRequest,
  replayed: boolean,
  extra: Record<string, unknown> = {},
): Response => {
  const body: CloudAgentTurnStartResponse = {
    protocol: TURN_PLANE_PROTOCOL,
    threadId: turn.threadId ?? "",
    turnId: turn.turnId,
    attemptGeneration: turn.attemptGeneration ?? 1,
    accepted: true,
    replayed,
  };
  return json({ ...body, ...extra }, 202);
};

const projectAgentTurnStart = async (
  host: AdmissionHost,
  turn: TurnRequest,
): Promise<void> => {
  if (turn.agentRole === "orchestrator") return;
  const attemptGeneration = turn.attemptGeneration ?? 1;
  const createdAt = Date.now();
  const source = CLOUD_TURN_SOURCES.includes(turn.source as CloudTurnSource)
    ? (turn.source as CloudTurnSource)
    : undefined;
  const events: OwnerEvent[] = [
    {
      ...host.ownerEventBase(turn, turn.turnId),
      kind: "turn.started",
      turnId: turn.turnId,
      turnKind: "agent",
      conversationId: turn.conversationId ?? "",
      sessionId: turn.threadId ?? "",
      lane: "agent",
      ...(source ? { source } : {}),
      ...(turn.clientMsgId ? { clientMsgId: turn.clientMsgId } : {}),
      threadId: turn.threadId ?? "",
      attemptGeneration,
      agentType: "general",
      execution: turn.execution!,
      prompt: turn.prompt,
      createdAt,
    } satisfies TurnStartedEvent,
  ];
  if (attemptGeneration === 1 && !turn.gateAdmittedByCaller) {
    events.push({
      ...host.ownerEventBase(turn, `${turn.threadId}:${attemptGeneration}`),
      kind: "thread.spawned",
      threadId: turn.threadId ?? "",
      conversationId: turn.conversationId ?? "",
      parentTurnId: turn.parentTurnId ?? turn.turnId,
      ...(turn.parentThreadId ? { parentThreadId: turn.parentThreadId } : {}),
      agentDepth: turn.agentDepth,
      attemptGeneration,
      description: turn.description ?? "",
      prompt: turn.prompt,
      execution: turn.execution!,
      placement: "cloud",
      ...(turn.originDeviceId ? { originDeviceId: turn.originDeviceId } : {}),
      ...(turn.originConversationId
        ? { originConversationId: turn.originConversationId }
        : {}),
      createdAt,
    } satisfies ThreadSpawnedEvent);
  }
  await host.deliverOwnerEventsDurable(events);
};

export const acceptAgentTurn = async (
  host: AdmissionHost,
  turn: TurnRequest,
  timing?: { receivedAt: number; admitMs: number; fenceMs: number },
): Promise<Response> => {
  const acceptStarted = performance.now();
  type Admission =
    | { response: Response }
    | {
        kind: "pre_canceled";
        cancellation: ExactTurnCancellation;
        ownsStorage: boolean;
      }
    | {
        kind: "start";
        sandboxId?: string;
        orphan?: PendingTerminal;
        orphanTurn?: TurnRequest;
      };
  const spareStarted = performance.now();
  const pinnedContainerId = turn.threadId
    ? await host.ctx.storage.get<string>(AGENT_THREAD_SANDBOX_KEY)
    : undefined;
  // An orchestrator whose container is asleep pins the owner's spare first; a
  // new agent thread's first turn claims it below. An agent thread is pinned to
  // its container on its first turn, so an unpinned one has never run here.
  const orchestratorContainerId =
    turn.threadId && turn.agentRole === "orchestrator"
      ? await orchestratorContainer(host, { ...turn, threadId: turn.threadId })
      : undefined;
  const claimsSpare =
    Boolean(turn.threadId) &&
    turn.agentRole !== "orchestrator" &&
    !pinnedContainerId &&
    !(await host.ctx.storage.get("turn"));
  const spareClaim = claimsSpare ? await claimAgentSpare(host, turn) : null;
  const spareClaimMs = Math.round(performance.now() - spareStarted);
  const spareContainerId = spareClaim?.sandboxId ?? null;
  const agentContainerId = turn.threadId
    ? (orchestratorContainerId ??
      pinnedContainerId ??
      spareContainerId ??
      (await agentSandboxId(turn.ownerId, turn.threadId)))
    : undefined;
  const storageStarted = performance.now();
  const admission = await host.ctx.blockConcurrencyWhile(
    async (): Promise<Admission> => {
      const current = await host.ctx.storage.get<TurnRequest>("turn");
      if (current?.kind === "agent") {
        const exactReplay = exactTurnIdentityMatches(current, turn);
        if (current.turnId !== turn.turnId) {
          const currentCancellation =
            await host.exactTurnCancellations.matching({
              turnId: current.turnId,
              ownerId: current.ownerId,
              ownerGeneration: current.ownerGeneration,
              attemptGeneration: current.attemptGeneration,
            });
          if (currentCancellation?.state === "pending") {
            return {
              response: json(
                {
                  accepted: false,
                  reason: "cancellation_join_pending",
                  currentTurnId: current.turnId,
                },
                409,
              ),
            };
          }
        }
        const currentAttempt = current.attemptGeneration;
        const [executionMarker, fallbackJournal] =
          Number.isSafeInteger(currentAttempt)
            ? await Promise.all([
                host.ctx.storage.get<AgentExecutionMarker>(
                  agentExecutionMarkerKey(current.turnId, currentAttempt!),
                ),
                host.ctx.storage.get<BuilderFallbackTranscript>(
                  builderFallbackTranscriptKey(current.turnId, currentAttempt!),
                ),
              ])
            : [undefined, undefined];
        const locallyRunning = host.agentTurnExecutions.has(current.turnId);
        if (locallyRunning || executionMarker || fallbackJournal) {
          if (!locallyRunning) {
            await host.ctx.storage.setAlarm(Date.now() + 1_000);
          }
          return {
            response: exactReplay
              ? host.agentTurnAccepted(turn, true, {
                  recovering: !locallyRunning,
                })
              : json(
                  {
                    accepted: false,
                    reason: "previous_turn_recovering",
                    currentTurnId: current.turnId,
                  },
                  409,
                ),
          };
        }
      }
      const cancellation = await host.exactTurnCancellations.matching({
        turnId: turn.turnId,
        ownerId: turn.ownerId,
        ownerGeneration: turn.ownerGeneration,
        attemptGeneration: turn.attemptGeneration,
      });
      if (cancellation) {
        const ownsStorage = !current || current.turnId === turn.turnId;
        if (ownsStorage && cancellation.state === "pending") {
          await host.ctx.storage.put({
            turn: durableTurnRecord(turn),
            turnId: turn.turnId,
            terminal: false,
            terminalDelivered: false,
            alarmAttempts: 0,
            alarmReconcile: false,
          });
        }
        return {
          kind: "pre_canceled",
          cancellation,
          ownsStorage,
        };
      }
      const pinned = await host.ctx.storage.get<string>(AGENT_THREAD_SANDBOX_KEY);
      const sandboxId = pinned ?? agentContainerId;
      const orphan =
        await host.ctx.storage.get<PendingTerminal>("pendingTerminal");
      const orphanTurn = orphan
        ? await host.ctx.storage.get<TurnRequest>("turn")
        : undefined;
      if (turn.orchestratorCli) {
        storeOrchestratorCliSpec(
          host.ctx.storage.sql,
          {
            turnId: turn.turnId,
            attemptGeneration: turn.attemptGeneration!,
          },
          turn.orchestratorCli,
        );
      }
      await host.ctx.storage.put({
        ...(sandboxId ? { sandboxId } : {}),
        ...(!pinned && turn.threadId && turn.agentRole !== "orchestrator" && sandboxId
          ? { [AGENT_THREAD_SANDBOX_KEY]: sandboxId }
          : {}),
        turn: durableTurnRecord(turn),
        turnId: turn.turnId,
        terminal: false,
        terminalDelivered: false,
        alarmAttempts: 0,
        alarmReconcile: false,
      });
      await host.ctx.storage.delete([
        "pendingTerminal",
        AGENT_RECOVERY_PENDING_KEY,
      ]);
      return {
        kind: "start",
        ...(sandboxId ? { sandboxId } : {}),
        orphan,
        orphanTurn,
      };
    },
  );
  if (claimsSpare) {
    settleAgentSpareClaim(
      host,
      turn.ownerId,
      spareClaim,
      Boolean(spareContainerId) &&
        "kind" in admission &&
        admission.kind === "start" &&
        admission.sandboxId === spareContainerId,
    );
  }
  if ("response" in admission) {
    await host.unregisterTurn(turn);
    if (!admission.response.ok) await host.releaseOwnerGate(turn);
    return admission.response;
  }
  if (admission.kind === "pre_canceled") {
    if (admission.cancellation.state === "pending") {
      const delivered = await host.deliverTerminal(turn, {
        turnId: turn.turnId,
        attemptGeneration: turn.attemptGeneration!,
        kind: "canceled",
        payload: { message: "Stopped. Nothing was changed." },
        threadError: "The agent was stopped.",
      });
      if (delivered) {
        if (
          !(await host.acknowledgeExactAgentTurnCancellation(
            admission.cancellation,
          ))
        ) {
          await host.unregisterTurn(turn);
          return json(
            {
              accepted: false,
              canceled: true,
              reason: "cancellation_acknowledgement_lost",
            },
            503,
          );
        }
        if (admission.ownsStorage && (await host.ownsExactTurn(turn))) {
          await host.deleteTurnStoragePreservingExactCancellations(turn, true);
        }
      }
    }
    await host.unregisterTurn(turn);
    await host.releaseOwnerGate(turn);
    return host.agentTurnAccepted(turn, false, {
      canceled: true,
      preAdmission: true,
      durable: true,
    });
  }
  const { orphan, orphanTurn } = admission;
  const { sandboxId } = admission;
  if (
    orphan &&
    orphanTurn &&
    orphan.turnId === orphanTurn.turnId &&
    orphan.turnId !== turn.turnId
  ) {
    host.ctx.waitUntil(
      host
        .trackTurn(orphanTurn.turnId, host.redeliverOrphan(orphanTurn, orphan))
        .catch(() => undefined),
    );
  }
  const watchdogDeadlineAt =
    Date.now() + agentLivenessWindowMs(turn);
  await host.mutateExactTurn(turn, async (txn) => {
    await txn.put(AGENT_WATCHDOG_DEADLINE_KEY, watchdogDeadlineAt);
    await txn.setAlarm(
      Math.min(watchdogDeadlineAt, Date.now() + AGENT_TURN_HEARTBEAT_MS),
    );
  });
  const storageMs = Math.round(performance.now() - storageStarted);
  const projectStarted = performance.now();
  await projectAgentTurnStart(host, turn);
  const projectStartMs = Math.round(performance.now() - projectStarted);
  log("info", "agent_turn_admitted", {
    conversationId: turn.conversationId ?? null,
    threadId: turn.threadId ?? null,
    turnId: turn.turnId,
    role: turn.agentRole ?? "agent",
    attemptGeneration: turn.attemptGeneration ?? 1,
    sandbox: sandboxId?.slice(0, 16) ?? null,
    spareClaimed: Boolean(spareContainerId && sandboxId === spareContainerId),
    receivedAt: timing?.receivedAt ?? Date.now(),
    admitMs: timing?.admitMs ?? 0,
    fenceMs: timing?.fenceMs ?? 0,
    spareClaimMs,
    storageMs,
    projectStartMs,
    totalMs:
      (timing?.admitMs ?? 0) +
      (timing?.fenceMs ?? 0) +
      Math.round(performance.now() - acceptStarted),
  });
  host.ctx.waitUntil(
    host.startAgentTurn(turn, sandboxId).catch(() => undefined),
  );
  return host.agentTurnAccepted(turn, false);
};

export const runAgentTurn = async (
  host: AdmissionHost,
  turn: TurnRequest,
  sandboxId: string | undefined,
  execution: TurnExecutionContext,
): Promise<void> => {
  execution.assertActive();
  if (!sandboxId) throw new AgentTurnAuthorityLostError();
  await host.runContainerAgentTurn(turn, sandboxId, execution);
};
