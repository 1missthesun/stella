import type { SandboxBackgroundHold } from "../sandbox-container.js";
import { newAgentThreadId } from "@stella/contracts/backend/agent-threads";
import { attachedToolPaths } from "@stella/executor-cloud/attached-tool-protocol";
import {
  advanceSandboxDestroyDebt,
  clearSandboxDestroyDebt,
  createSandboxDestroyDebt,
  isSandboxDestroyDue,
  listSandboxDestroyDebts,
  persistSandboxDestroyDebt,
  readSandboxDestroyDebt,
  sandboxDestroyDebtKey,
  SandboxLifecycleDeferredError,
  sandboxLifecycleFailureFields,
  SANDBOX_WORKLOADS,
} from "../sandbox-lifecycle.js";
import {
  acquireAgentContainerSlot as acquireSharedAgentContainerSlot,
  AgentContainerRefusedError,
  agentContainerRunning,
  agentContainerSize,
  agentContainerState,
  type AgentContainerState,
  materializeAgentWorld,
  openAgentSession,
  releaseAgentContainer,
} from "../agent-container.js";
import { CloudHomeStore, gateHomeControl } from "../cloud-home-store.js";
import {
  materializeCloudSkillSnapshot,
  mirrorCloudSkillsIntoHome,
  skillsCatalogDigest,
} from "../cloud-skill-materializer.js";
import { executorSessionEnvironment } from "../executor-session-env.js";
import { sandboxClient } from "../sandbox-client.js";
import {
  SANDBOX_EXECUTOR,
  SANDBOX_PAGE_CACHE_WARM_COMMAND,
  SANDBOX_PAGE_CACHE_WARM_SYNC_COMMAND,
} from "../sandbox-code.js";
import { agentRulesSection } from "./agent-rules.js";
import { buildCloudGeneralAgentSystemPrompt } from "./container-turn.js";
import { builderServiceSecret } from "../secret-rotation.js";
import { snapshotAllowsCloudSandbox } from "../owner-gate.js";
import { agentSandboxId, agentTurnSessionId, WORLD_ROOT, worldName } from "../workspace.js";
import { initialInstanceSize, isInstanceSize } from "../instance-size.js";
import type { InstanceSize } from "../instance-size.js";
import type {
  SandboxDestroyDebt,
  SandboxTarget,
  SandboxWorkload,
} from "../sandbox-lifecycle.js";
import type { TurnExecutionContext } from "../turn-cancellation.js";
import type { BuildSessionInternals } from "./host.js";
import { AgentTurnError } from "./shared/errors.js";
import type { Env } from "./shared/env.js";
import {
  AGENT_THREAD_SANDBOX_KEY,
  agentExecutionMarkerKey,
  BUILD_SESSION_CONTAINER_SIZE_KEYS,
  errorMessage,
  exactTurnIdentityMatches,
  json,
  log,
  normalizeToolWorkspaceRootLines,
  withInfrastructureDeadline,
} from "./shared/keys.js";
import type { AgentExecutionMarker, TurnRequest } from "./shared/types.js";
import { ownerGateStub } from "../rpc-release.js";
import type {
  AgentSpareClaim,
  AgentSpareClaudePrewarm,
  AgentSpareReturnDisposition,
} from "../owner-gate/types.js";
import { containerCapsEnabled } from "../container-cap.js";
import { cloudAgentCaps } from "../selfhost/owner-mode.js";
import { conversationWorldName } from "../slack/scope.js";

export type SessionSandboxHost = Pick<
  BuildSessionInternals,
  | "ctx"
  | "env"
  | "currentSandboxTarget"
  | "destroySandboxDurably"
  | "releaseAgentSessionResources"
  | "sandbox"
  | "sandboxContainerRunning"
>;

const sandboxSleepAfterMs = (
  env: Pick<Env, "SANDBOX_IDLE_TIMEOUT_MS">,
): number | undefined => {
  const value = Number(env.SANDBOX_IDLE_TIMEOUT_MS);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
};

const DEFAULT_ORCHESTRATOR_IDLE_TIMEOUT_MS = 2 * 60_000;

export const orchestratorSleepAfterMs = (
  env: Pick<Env, "ORCHESTRATOR_IDLE_TIMEOUT_MS">,
): number => {
  const value = Number(env.ORCHESTRATOR_IDLE_TIMEOUT_MS);
  return Number.isSafeInteger(value) && value > 0
    ? value
    : DEFAULT_ORCHESTRATOR_IDLE_TIMEOUT_MS;
};

export const turnSleepAfterMs = (
  env: Pick<Env, "SANDBOX_IDLE_TIMEOUT_MS" | "ORCHESTRATOR_IDLE_TIMEOUT_MS">,
  turn: Pick<TurnRequest, "agentRole"> | undefined,
): number | undefined =>
  turn?.agentRole === "orchestrator"
    ? orchestratorSleepAfterMs(env)
    : sandboxSleepAfterMs(env);

const DEFAULT_PREWARM_IDLE_TIMEOUT_MS = 90_000;

const sandboxPrewarmSleepAfterMs = (
  env: Pick<
    Env,
    "SANDBOX_IDLE_TIMEOUT_MS" | "SANDBOX_PREWARM_IDLE_TIMEOUT_MS"
  >,
): number => {
  const configured = Number(env.SANDBOX_PREWARM_IDLE_TIMEOUT_MS);
  const prewarm =
    Number.isSafeInteger(configured) && configured > 0
      ? configured
      : DEFAULT_PREWARM_IDLE_TIMEOUT_MS;
  const afterTurn = sandboxSleepAfterMs(env);
  return afterTurn === undefined ? prewarm : Math.min(prewarm, afterTurn);
};

export const sandboxHandle = (
  env: Env,
  target: SandboxTarget,
  idleTimeoutMs: number | undefined = sandboxSleepAfterMs(env),
  world?: string,
  owner?: string,
) =>
  sandboxClient(env.Sandbox, target.sandboxId, {
    size: target.size,
    workload: target.workload,
    ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
    ...(world ? { world } : {}),
    ...(owner ? { owner } : {}),
  });

const RETIRE_SANDBOX_ID =
  /^(?:(?:agent|world|app)-[0-9a-f]{40}|echo-[0-9a-f-]{36})$/u;

const isWorldSandboxId = (sandboxId: string): boolean =>
  sandboxId.startsWith("agent-") || sandboxId.startsWith("world-");

export const retireSandboxInstance = async (
  env: Env,
  request: Request,
): Promise<Response> => {
  const raw = (await request.json().catch(() => null)) as unknown;
  const body =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const sandboxId = typeof body.sandboxId === "string" ? body.sandboxId : "";
  const size = body.size;
  const workload = body.workload;
  if (
    !RETIRE_SANDBOX_ID.test(sandboxId) ||
    !isInstanceSize(size) ||
    typeof workload !== "string" ||
    !(SANDBOX_WORKLOADS as readonly string[]).includes(workload) ||
    (isWorldSandboxId(sandboxId) && workload !== "world") ||
    (!isWorldSandboxId(sandboxId) && workload !== "app-build")
  ) {
    return json({ ok: false, reason: "invalid_target" }, 400);
  }
  const target: SandboxTarget = {
    sandboxId,
    size,
    workload: workload as SandboxWorkload,
  };
  const sandbox = sandboxHandle(env, target);
  try {
    await withInfrastructureDeadline(
      sandbox.destroy(),
      30_000,
      "Sandbox destruction did not settle.",
    );
  } catch (error) {
    const failure = sandboxLifecycleFailureFields(error);
    log("error", "sandbox_operator_destroy_failed", {
      workload: target.workload,
      instanceSize: target.size,
      ...failure,
    });
    return json(
      {
        ok: false,
        reason: "destroy_failed",
        target,
        ...failure,
      },
      502,
    );
  }
  log("info", "sandbox_retired_by_operator", {
    workload: target.workload,
    instanceSize: target.size,
  });
  return json({ ok: true, target });
};

const DEFAULT_AGENT_SPARE_IDLE_TIMEOUT_MS = 3 * 60_000;

const agentSpareSleepAfterMs = (env: Pick<Env, "AGENT_SPARE_IDLE_TIMEOUT_MS">): number => {
  const configured = Number(env.AGENT_SPARE_IDLE_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured > 0
    ? configured
    : DEFAULT_AGENT_SPARE_IDLE_TIMEOUT_MS;
};

/** What woke an owner's spare, in `agent_spare_prepared`, so its cost can be split by path. */
export type AgentSpareSource = "claim" | "orchestrator_prewarm" | "orchestrator_claim" | "pi_composer" | "pi_turn" | "pi_claim";

const PI_AGENT_SPARE_SOURCES: readonly AgentSpareSource[] = ["pi_composer", "pi_turn", "pi_claim"];

/**
 * A spare boots into the owner's personal world, so only a turn of that same world may take it. A Slack crew's
 * conversation works in its crew's world and must never be handed a container holding the owner's personal files.
 */
const turnWorkIsSpareWorld = async (
  env: Env,
  turn: { ownerId: string; conversationId?: string; originConversationId?: string },
): Promise<boolean> => {
  try {
    return (
      (await conversationWorldName(env, turn.ownerId, turn.conversationId ?? turn.originConversationId, worldName)) ===
      (await worldName(turn.ownerId))
    );
  } catch {
    return false;
  }
};

type ReservedAgentSpare = {
  sandboxId: string;
  threadId?: string;
  ownerGeneration: string;
  existing: boolean;
  ready: boolean;
  claudePrewarm?: AgentSpareClaudePrewarm;
};

const AGENT_SPARE_BOOT_DEADLINE_MS = 25_000;

/**
 * Names the owner's spare: null while spares are off, or for an owner whose plan has no cloud containers or who has
 * not started a cloud task lately (the owner gate decides; chat turns and typing alone never qualify).
 */
const reserveAgentSpare = async (env: Env, ownerId: string): Promise<ReservedAgentSpare | null> => {
  if (env.AGENT_SPARES !== "1") return null;
  if (containerCapsEnabled(env) && cloudAgentCaps(env).maxConcurrent === 1) return null;
  const reserved = await ownerGateStub(env.OWNER_GATES, ownerId)
    .reserveAgentSpare({
      candidate: await agentSandboxId(ownerId, `spare:${crypto.randomUUID()}`),
      threadId: newAgentThreadId(),
    })
    .catch(() => null);
  return reserved ?? null;
};

/**
 * Boots (or keeps awake) the reserved spare agent container, so the next new agent thread starts in a running one
 * instead of waiting for Cloudflare to place, pull and boot a container. Stella pays for it until a thread adopts it.
 */
const bootAgentSpare = async (
  env: Env,
  ownerId: string,
  reserved: ReservedAgentSpare,
  source: AgentSpareSource,
): Promise<void> => {
  const { sandboxId, threadId } = reserved;
  // Another boot is already in flight for this exact spare within the unready TTL window.
  if (reserved.existing && !reserved.ready) return;
  const ownerWorld = await worldName(ownerId);
  const spare = sandboxClient(env.Sandbox, sandboxId, {
    size: initialInstanceSize({}),
    workload: "world",
    idleTimeoutMs: agentSpareSleepAfterMs(env),
    world: ownerWorld,
    owner: ownerId,
    spare: true,
  });
  const started = performance.now();
  const warmBuildSession = threadId
    ? env.BUILD_SESSIONS.getByName(threadId)
        .fetch("https://build-session/warm", { method: "POST" })
        .then((response) => response.body?.cancel())
        .catch(() => undefined)
    : Promise.resolve();

  if (reserved.existing && reserved.ready) {
    try {
      await Promise.all([
        withInfrastructureDeadline(
          spare.exec("true"),
          AGENT_SPARE_BOOT_DEADLINE_MS,
          "The spare agent container keepalive did not settle.",
        ),
        warmBuildSession,
      ]);
    } catch (error) {
      const cleared = await ownerGateStub(env.OWNER_GATES, ownerId)
        .clearAgentSpare({ sandboxId })
        .catch(() => false);
      if (cleared) {
        await spare.destroy().catch(() => undefined);
      }
      log("error", "agent_spare_prepare_failed", {
        sandbox: sandboxId.slice(0, 16),
        source,
        retired: cleared,
        ...sandboxLifecycleFailureFields(error),
      });
      return;
    }
    log("info", "agent_spare_prepared", {
      sandbox: sandboxId.slice(0, 16),
      ownerId,
      source,
      alreadyRunning: true,
      startMs: Math.round(performance.now() - started),
    });
    return;
  }

  const skillHome = env.AGENT_HOME
    ? new CloudHomeStore(env.AGENT_HOME, {
        ownerId,
        ownerGeneration: reserved.ownerGeneration,
        control: gateHomeControl(env.OWNER_GATES, ownerId),
      })
    : undefined;
  const skillCatalogPromise = skillHome
    ? skillHome.loadSkillCatalog("general").catch(() => undefined)
    : Promise.resolve(undefined);
  const warmSessionId = `spare-warm-${crypto.randomUUID().slice(0, 8)}`;
  let session: Awaited<ReturnType<typeof openAgentSession>>;
  try {
    session = await withInfrastructureDeadline(
      openAgentSession(spare, {
        id: warmSessionId,
        cwd: "/opt/stella",
        commandTimeoutMs: AGENT_SPARE_BOOT_DEADLINE_MS,
        env: executorSessionEnvironment(),
        normalize: {
          root: WORLD_ROOT,
          command: ["set -eux", ...normalizeToolWorkspaceRootLines(WORLD_ROOT)].join("; "),
        },
      }),
      AGENT_SPARE_BOOT_DEADLINE_MS,
      "The spare agent container did not start.",
    );
  } catch (error) {
    const cleared = await ownerGateStub(env.OWNER_GATES, ownerId)
      .clearAgentSpare({ sandboxId })
      .catch(() => false);
    if (cleared) {
      await spare.destroy().catch(() => undefined);
    }
    log("error", "agent_spare_prepare_failed", {
      sandbox: sandboxId.slice(0, 16),
      source,
      retired: cleared,
      ...sandboxLifecycleFailureFields(error),
    });
    return;
  }

  // Renew the unready reservation after container boot (which can approach the 30 s unready TTL)
  // and immediately destroy if already superseded (unready spares can never be claimed).
  const stillMineAfterBoot = await ownerGateStub(env.OWNER_GATES, ownerId)
    .renewAgentSpare({ sandboxId })
    .catch(() => "unknown" as const);
  if (stillMineAfterBoot === false) {
    await spare.deleteSession(warmSessionId).catch(() => undefined);
    await spare.destroy().catch(() => undefined);
    log("info", "agent_spare_superseded", {
      sandbox: sandboxId.slice(0, 16),
      source,
      phase: "post_boot",
      startMs: Math.round(performance.now() - started),
    });
    return;
  }

  let worldMaterialized = false;
  let skillsMaterialized = false;
  let materializedSkills:
    | Awaited<ReturnType<typeof materializeCloudSkillSnapshot>>
    | undefined;
  const pageCacheWarm = reserved.claudePrewarm
    ? Promise.resolve()
    : withInfrastructureDeadline(
        spare.exec(SANDBOX_PAGE_CACHE_WARM_SYNC_COMMAND),
        15_000,
        "Spare page-cache warm did not settle.",
      ).catch(() => undefined);
  const rulesSectionPromise = reserved.claudePrewarm
    ? agentRulesSection(
        env,
        { ownerId, ownerGeneration: reserved.ownerGeneration },
        {
          memoryEnabled: reserved.claudePrewarm.memoryEnabled,
          worldMemoryEmpty: reserved.claudePrewarm.worldMemoryEmpty,
        },
      ).catch(() => undefined)
    : Promise.resolve(undefined);

  const worldAndSkills = (async () => {
    const publicOrigin = (env.CLOUD_BUILDER_PUBLIC_URL ?? "").trim();
    if (publicOrigin) {
      const materialized = await materializeAgentWorld(session, {
        secret: builderServiceSecret(env),
        origin: publicOrigin,
        worldRoot: WORLD_ROOT,
        worldName: ownerWorld,
        turnId: warmSessionId,
        attemptGeneration: 1,
        ttlMs: 60_000,
        timeoutMs: 20_000,
        view: "",
      }).catch(() => ({ ok: false as const }));
      if (materialized.ok) {
        worldMaterialized = true;
        await session.markWorldMaterialized?.(ownerWorld).catch(() => undefined);
      }
    }
    const catalog = await skillCatalogPromise;
    if (skillHome && catalog && catalog.entries.length > 0) {
      try {
        const materialized = await materializeCloudSkillSnapshot({
          home: skillHome,
          snapshot: catalog,
          session,
          assertActive: () => undefined,
        });
        await mirrorCloudSkillsIntoHome({ session, catalog: materialized });
        await session
          .markSkillsMaterialized?.(skillsCatalogDigest(catalog))
          .catch(() => undefined);
        materializedSkills = materialized;
        skillsMaterialized = true;
      } catch {
      }
    }
  })();

  const [, , , rulesSection] = await Promise.all([
    pageCacheWarm,
    worldAndSkills,
    warmBuildSession,
    rulesSectionPromise,
  ]);
  let keeperWarmed = false;
  let accountEmptyVerified = false;
  let worldIndexReady = false;
  let keeperReason: string | undefined;
  let warmSpareMs = 0;
  if (worldMaterialized || (threadId && reserved.claudePrewarm)) {
    const stillMineBeforeWarm = await ownerGateStub(env.OWNER_GATES, ownerId)
      .renewAgentSpare({ sandboxId })
      .catch(() => "unknown" as const);
    if (stillMineBeforeWarm === false) {
      await spare.deleteSession(warmSessionId).catch(() => undefined);
      await spare.destroy().catch(() => undefined);
      log("info", "agent_spare_superseded", {
        sandbox: sandboxId.slice(0, 16),
        source,
        phase: "pre_warm",
        startMs: Math.round(performance.now() - started),
      });
      return;
    }
    const warmSpareStarted = performance.now();
    try {
      const warmInputPath = "/home/stella-host-state/claude-keepers/prewarm-input.json";
      const warmInput = {
        worldIndex: worldMaterialized,
        ...(threadId && reserved.claudePrewarm
          ? {
              claude: {
                threadId,
                accountKey: reserved.claudePrewarm.accountKey,
                model: reserved.claudePrewarm.model,
                reasoningEffort: reserved.claudePrewarm.reasoningEffort,
                systemPrompt: buildCloudGeneralAgentSystemPrompt({
                  rulesSection,
                }),
                ...(materializedSkills ? { skills: materializedSkills } : {}),
              },
            }
          : {}),
      };
      await session.prepareFiles({
        dirs: [{ path: "/home/stella-host-state/claude-keepers", mode: "700" }],
        files: [
          {
            path: warmInputPath,
            content: JSON.stringify(warmInput),
            mode: "600",
          },
        ],
      });
      const warmed = await withInfrastructureDeadline(
        session.exec(`${SANDBOX_EXECUTOR} --warm-spare ${warmInputPath}`, {
          timeout: 20_000,
        }),
        20_000,
        "Spare executor prewarm did not settle.",
      );
      if (warmed.success) {
        const lastLine = warmed.stdout.trim().split("\n").at(-1) ?? "";
        const parsed = JSON.parse(lastLine) as {
          worldIndexReady?: boolean;
          keeperWarmed?: boolean;
          accountEmptyVerified?: boolean;
          reason?: string;
        };
        worldIndexReady = parsed.worldIndexReady === true;
        keeperWarmed = parsed.keeperWarmed === true;
        accountEmptyVerified = parsed.accountEmptyVerified === true;
        keeperReason = parsed.reason;
        if (keeperWarmed && threadId) {
          await session.markClaudeKeeperWarmed?.(threadId).catch(() => undefined);
        }
      } else {
        keeperReason = `exit_${warmed.exitCode}:${warmed.stderr.trim().slice(-160)}`;
      }
    } catch (error) {
      keeperReason = errorMessage(error).slice(0, 160);
    }
    warmSpareMs = Math.round(performance.now() - warmSpareStarted);
  }
  await spare.deleteSession(warmSessionId).catch(() => undefined);
  const marked = await ownerGateStub(env.OWNER_GATES, ownerId)
    .markAgentSpareReady({ sandboxId })
    .catch(() => "unknown" as const);
  if (marked === false) {
    // An unready spare can never be claimed, so an explicit false means this reservation was
    // superseded or cleared; destroy immediately instead of leaving a paid unclaimable container.
    await spare.destroy().catch(() => undefined);
    log("info", "agent_spare_superseded", {
      sandbox: sandboxId.slice(0, 16),
      source,
      phase: "mark_ready",
      startMs: Math.round(performance.now() - started),
    });
    return;
  }
  log("info", "agent_spare_prepared", {
    sandbox: sandboxId.slice(0, 16),
    ownerId,
    source,
    alreadyRunning: false,
    worldMaterialized,
    worldIndexReady,
    skillsMaterialized,
    keeperWarmed,
    ...(accountEmptyVerified ? { accountEmptyVerified: true } : {}),
    ...(keeperReason ? { keeperReason } : {}),
    warmSpareMs,
    threadWarmed: Boolean(threadId),
    startMs: Math.round(performance.now() - started),
  });
};

/** Reserves the owner's spare when they may have one, and boots or keeps it awake. */
export const prepareAgentSpare = async (
  env: Env,
  ownerId: string,
  source: AgentSpareSource,
): Promise<void> => {
  const reserved = await reserveAgentSpare(env, ownerId);
  if (reserved) await bootAgentSpare(env, ownerId, reserved, source);
};

/**
 * An orchestrator whose own container isn't running takes the owner's spare, instead of waiting for Cloudflare to
 * place, pull and boot one (often 10-25 s on a machine without the owner's snapshot). Its state lives in its turn
 * checkpoints, not the container, so any warm container of the owner's world serves it. The caller pins the thread to
 * the spare it got; for an owner who started a cloud task lately, the next spare starts booting either way, for the
 * task the orchestrator is likely to start.
 */
export const claimOrchestratorSpare = async (
  host: Pick<SessionSandboxHost, "ctx" | "env">,
  turn: Pick<TurnRequest, "ownerId" | "threadId" | "conversationId" | "originConversationId"> & { turnId?: string },
  current: string,
  options: { mayBeRunning?: boolean; bootNext?: boolean } = {},
): Promise<AgentSpareClaim | null> => {
  if (host.env.AGENT_SPARES !== "1") return null;
  if (!(await turnWorkIsSpareWorld(host.env, turn))) {
    log("info", "orchestrator_spare_skipped", { threadId: turn.threadId, reason: "other_world" });
    return null;
  }
  const size = await agentContainerSize(
    host.ctx.storage,
    BUILD_SESSION_CONTAINER_SIZE_KEYS,
    initialInstanceSize({}),
  );
  if (size !== initialInstanceSize({})) return null;
  const sessionKey = host.ctx.id.toString();
  const cachedRunning = orchestratorConfirmedRunning.get(sessionKey);
  const recentlyRunning =
    options.mayBeRunning !== false &&
    cachedRunning !== undefined &&
    cachedRunning.sandboxId === current &&
    Date.now() - cachedRunning.at < ORCHESTRATOR_RUNNING_CACHE_MS;
  const checked = performance.now();
  const running =
    options.mayBeRunning === false
      ? false
      : recentlyRunning
        ? true
        : await agentContainerRunning(
            sandboxClient(host.env.Sandbox, current, { size, workload: "world" }),
            log,
          );
  const checkMs = Math.round(performance.now() - checked);
  if (running) {
    if (!recentlyRunning) {
      orchestratorConfirmedRunning.set(sessionKey, { sandboxId: current, at: Date.now() });
    }
    return null;
  }
  orchestratorConfirmedRunning.delete(sessionKey);
  const claimed = await ownerGateStub(host.env.OWNER_GATES, turn.ownerId)
    .claimAgentSpareLease({ requireReady: true })
    .catch(() => null);
  // Only the prewarm of the user's own message asks for the next one (admission of that same turn, and of a wake or
  // scheduled turn, does not), and the owner gate boots it only for an owner who started a cloud task lately. On
  // capped servers, defer booting a speculative spare when the foreground orchestrator still has to cold-start its own
  // container.
  if (options.bootNext === true && (!containerCapsEnabled(host.env) || claimed !== null)) {
    host.ctx.waitUntil(
      prepareAgentSpare(
        host.env,
        turn.ownerId,
        turn.turnId ? "orchestrator_claim" : "orchestrator_prewarm",
      ).catch(() => undefined),
    );
  }
  log("info", claimed ? "orchestrator_spare_claimed" : "orchestrator_spare_missing", {
    ...(turn.turnId ? { turnId: turn.turnId } : {}),
    threadId: turn.threadId,
    checkMs,
    ...(claimed ? { sandbox: claimed.sandboxId.slice(0, 16) } : {}),
  });
  return claimed;
};

const orchestratorContainerClaims = new Map<string, Promise<string>>();
const orchestratorPrewarming = new Map<string, string>();
const orchestratorConfirmedRunning = new Map<string, { sandboxId: string; at: number }>();
const ORCHESTRATOR_RUNNING_CACHE_MS = 30_000;

/**
 * The container an orchestrator's next turn runs in: its pinned (or default) one when that is running, else the
 * owner's spare, pinned to the thread. The turn-start prewarm and the turn's admission ask at the same moment, so one
 * claim runs per session at a time and the later caller takes what it pinned.
 */
export const orchestratorContainer = (
  host: Pick<SessionSandboxHost, "ctx" | "env">,
  turn: Pick<TurnRequest, "ownerId" | "conversationId" | "originConversationId"> & {
    threadId: string;
    turnId?: string;
  },
  options: { bootNextSpare?: boolean } = {},
): Promise<string> => {
  const key = host.ctx.id.toString();
  const pending = orchestratorContainerClaims.get(key);
  if (pending) return pending;
  const prewarming = orchestratorPrewarming.get(key);
  if (prewarming) return Promise.resolve(prewarming);
  const claim = (async () => {
    const [pinned, existingTurn] = await Promise.all([
      host.ctx.storage.get<string>(AGENT_THREAD_SANDBOX_KEY),
      host.ctx.storage.get("turn"),
    ]);
    const current = pinned ?? (await agentSandboxId(turn.ownerId, turn.threadId));
    const spare = await claimOrchestratorSpare(host, turn, current, {
      mayBeRunning: Boolean(pinned || existingTurn),
      ...(options.bootNextSpare ? { bootNext: true } : {}),
    });
    if (spare && (await pinThreadToSpare(host.ctx.storage, pinned, spare.sandboxId))) {
      host.ctx.waitUntil(
        ownerGateStub(host.env.OWNER_GATES, turn.ownerId)
          .confirmAgentSpareClaim(spare)
          .catch(() => undefined),
      );
      return spare.sandboxId;
    }
    if (spare) await returnAgentSpare(host.env, turn.ownerId, spare);
    return (await host.ctx.storage.get<string>(AGENT_THREAD_SANDBOX_KEY)) ?? current;
  })().finally(() => orchestratorContainerClaims.delete(key));
  orchestratorContainerClaims.set(key, claim);
  return claim;
};

/**
 * A task whose container session never opened leaves that Sandbox: the thread is pinned to a fresh one, so its next
 * attempt boots there instead of waiting on the same stuck Durable Object again (prod, Dec 4: two attempts on one
 * Sandbox, neither booted nor failed). Null when another claim already moved the thread.
 */
export const moveThreadOffStuckSandbox = async (
  storage: DurableObjectStorage,
  turn: { ownerId: string; threadId: string },
  stuck: string,
): Promise<string | null> => {
  const next = await agentSandboxId(turn.ownerId, `${turn.threadId}:after-stuck:${crypto.randomUUID()}`);
  return await storage.transaction(async (txn) => {
    const pinned = await txn.get<string>(AGENT_THREAD_SANDBOX_KEY);
    if (pinned !== undefined && pinned !== stuck) return null;
    await txn.put(AGENT_THREAD_SANDBOX_KEY, next);
    return next;
  });
};

/** Pins the thread to the spare it claimed, unless another claim pinned it to a different container meanwhile. */
export const pinThreadToSpare = async (
  storage: DurableObjectStorage,
  expected: string | undefined,
  spare: string,
): Promise<boolean> =>
  await storage.transaction(async (txn) => {
    if ((await txn.get<string>(AGENT_THREAD_SANDBOX_KEY)) !== expected) return false;
    await txn.put(AGENT_THREAD_SANDBOX_KEY, spare);
    return true;
  });

/**
 * The owner's spare for a new agent thread's first turn, when one fits it. Admission confirms the claim once the turn
 * runs in it, or returns it.
 */
export const claimAgentSpare = async (
  host: Pick<SessionSandboxHost, "ctx" | "env">,
  turn: TurnRequest,
): Promise<AgentSpareClaim | null> => {
  if (
    host.env.AGENT_SPARES !== "1" ||
    !turn.threadId ||
    turn.agentRole === "orchestrator" ||
    initialInstanceSize({ workspace: turn.workspace }) !== initialInstanceSize({})
  ) {
    return null;
  }
  // A thread raised to a larger size after running out of memory keeps that size.
  const size = await agentContainerSize(
    host.ctx.storage,
    BUILD_SESSION_CONTAINER_SIZE_KEYS,
    initialInstanceSize({}),
  );
  if (size !== initialInstanceSize({})) return null;
  if (!(await turnWorkIsSpareWorld(host.env, turn))) {
    log("info", "agent_spare_skipped", { turnId: turn.turnId, threadId: turn.threadId, reason: "other_world" });
    return null;
  }
  // A thread that already ran (before threads were pinned on their first turn) keeps its own warm container.
  // A brand-new first attempt has never booted a container of its own, so skip probing a cold Sandbox DO.
  if ((turn.attemptGeneration ?? 1) > 1) {
    const own = await agentSandboxId(turn.ownerId, turn.threadId);
    if (await agentContainerRunning(sandboxClient(host.env.Sandbox, own, { size, workload: "world" }), log)) {
      return null;
    }
  }
  const claimed = await ownerGateStub(host.env.OWNER_GATES, turn.ownerId)
    .claimAgentSpareLease({ requireReady: true })
    .catch(() => null);
  if (claimed) {
    log("info", "agent_spare_claimed", {
      turnId: turn.turnId,
      threadId: turn.threadId,
      sandbox: claimed.sandboxId.slice(0, 16),
    });
  }
  return claimed;
};

const AGENT_SPARE_RETURN_ATTEMPTS = 4;
const AGENT_SPARE_RETURN_RETRY_MS = 1_000;

/**
 * Hands an unused claimed spare back to the owner, or stops it when a newer spare took its place. Only the gate's
 * answer can stop it: a return whose answer was lost may already have made it the owner's spare, which another
 * thread can be running in, so an unanswered return leaves the container to sleep on its idle timeout.
 */
export const returnAgentSpare = async (env: Env, ownerId: string, spare: AgentSpareClaim): Promise<void> => {
  const sandbox = spare.sandboxId.slice(0, 16);
  let disposition: AgentSpareReturnDisposition | undefined;
  for (let attempt = 1; attempt <= AGENT_SPARE_RETURN_ATTEMPTS && !disposition; attempt += 1) {
    if (attempt > 1) await scheduler.wait(AGENT_SPARE_RETURN_RETRY_MS * 2 ** (attempt - 2));
    disposition = await ownerGateStub(env.OWNER_GATES, ownerId)
      .returnAgentSpareLease(spare)
      .catch((error: unknown) => {
        log("error", "agent_spare_return_failed", { sandbox, attempt, message: errorMessage(error) });
        return undefined;
      });
  }
  log(disposition ? "info" : "error", "agent_spare_returned", { sandbox, disposition: disposition ?? "unanswered" });
  if (disposition !== "displaced") return;
  await sandboxClient(env.Sandbox, spare.sandboxId, { size: initialInstanceSize({}), workload: "world" })
    .destroy({ keepSnapshot: true })
    .catch(() => undefined);
};

/**
 * The owner a prewarm request for this session may act for: its stored turn's owner (or none yet), with a plan that
 * allows cloud containers. Otherwise the refusal to answer with.
 */
const prewarmOwner = async (
  host: Pick<SessionSandboxHost, "ctx" | "env">,
  request: Request,
): Promise<
  | { ownerId: string; threadId: string; conversationId?: string; raw: Record<string, unknown> | null }
  | Response
> => {
  const raw = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const ownerId = typeof raw?.ownerId === "string" ? raw.ownerId.trim() : "";
  const threadId =
    typeof raw?.threadId === "string" ? raw.threadId.trim() : "";
  if (!ownerId || ownerId.length > 512 || !threadId || threadId.length > 512) {
    return json({ error: "ownerId and threadId are required." }, 400);
  }
  const stored = await host.ctx.storage.get<TurnRequest>("turn");
  if (
    stored &&
    (stored.ownerId !== ownerId ||
      (stored.threadId !== undefined && stored.threadId !== threadId))
  ) {
    return json({ prewarmed: false, reason: "owner_mismatch" }, 409);
  }
  const snapshot = await ownerGateStub(host.env.OWNER_GATES, ownerId)
    .snapshot()
    .catch(() => null);
  if (!snapshot || !snapshotAllowsCloudSandbox(snapshot)) {
    return json({ prewarmed: false, reason: "subscription_required" }, 403);
  }
  const asked = typeof raw?.conversationId === "string" ? raw.conversationId.trim() : "";
  const conversationId = stored?.conversationId ?? stored?.originConversationId ?? (asked || undefined);
  return { ownerId, threadId, ...(conversationId ? { conversationId } : {}), raw };
};

/**
 * Boots only the owner's spare agent container, for an orchestrator that runs without a container of its own (pi):
 * its first cloud task then starts in a running container. Answers `eligible: false` for an owner who may not have
 * one, so the caller stops asking for a while.
 */
export const prepareOwnerAgentSpare = async (
  host: Pick<SessionSandboxHost, "ctx" | "env">,
  request: Request,
): Promise<Response> => {
  const owner = await prewarmOwner(host, request);
  if (owner instanceof Response) return owner;
  const source =
    PI_AGENT_SPARE_SOURCES.find((candidate) => candidate === owner.raw?.source) ?? "pi_turn";
  const reserved = await reserveAgentSpare(host.env, owner.ownerId);
  if (!reserved) return json({ preparing: false, eligible: false });
  host.ctx.waitUntil(
    bootAgentSpare(host.env, owner.ownerId, reserved, source).catch(() => undefined),
  );
  return json({ preparing: true, eligible: true }, 202);
};

export const prewarmOrchestratorContainer = async (
  host: SessionSandboxHost,
  request: Request,
): Promise<Response> => {
  const owner = await prewarmOwner(host, request);
  if (owner instanceof Response) return owner;
  const { ownerId, threadId, conversationId } = owner;
  const turnWorld = await conversationWorldName(host.env, ownerId, conversationId, worldName).catch(() => null);
  if (!turnWorld) return json({ prewarmed: false, reason: "world_unavailable" }, 503);
  const forTurn = owner.raw?.turn === true;
  const spareWorldMatches = turnWorld === (await worldName(ownerId)) && owner.raw?.noSpare !== true;
  const spareSource: AgentSpareSource = forTurn ? "orchestrator_claim" : "orchestrator_prewarm";
  const capped = containerCapsEnabled(host.env);
  if (spareWorldMatches && !capped) {
    host.ctx.waitUntil(
      prepareAgentSpare(host.env, ownerId, spareSource).catch(() => undefined),
    );
  }
  const sandboxId = await orchestratorContainer(host, {
    ownerId,
    threadId,
    ...(conversationId ? { conversationId } : {}),
    ...(forTurn ? { turnId: "prewarm-turn" } : {}),
  }, { bootNextSpare: spareWorldMatches });
  // Record the sandbox we are about to boot so a racing or later claim knows this container may be running.
  if (!(await host.ctx.storage.get<string>(AGENT_THREAD_SANDBOX_KEY))) {
    await host.ctx.storage.put(AGENT_THREAD_SANDBOX_KEY, sandboxId);
  }
  const sessionKey = host.ctx.id.toString();
  orchestratorPrewarming.set(sessionKey, sandboxId);
  try {
    const size = await agentContainerSize(
      host.ctx.storage,
      BUILD_SESSION_CONTAINER_SIZE_KEYS,
      initialInstanceSize({}),
    );
    const handle = sandboxHandle(
      host.env,
      {
        sandboxId,
        size,
        workload: "world",
      },
      sandboxPrewarmSleepAfterMs(host.env),
      turnWorld,
      ownerId,
    );
    if (await host.sandboxContainerRunning(handle)) {
      orchestratorConfirmedRunning.set(sessionKey, { sandboxId, at: Date.now() });
      if (spareWorldMatches && capped) {
        host.ctx.waitUntil(
          prepareAgentSpare(host.env, ownerId, spareSource).catch(() => undefined),
        );
      }
      return json({ prewarmed: true, alreadyRunning: true });
    }
    const started = performance.now();
    try {
      await withInfrastructureDeadline(
        handle.exec("true"),
        120_000,
        "Orchestrator container prewarm did not settle.",
      );
    } catch (error) {
      log("error", "orchestrator_container_prewarm_failed", {
        ...sandboxLifecycleFailureFields(error),
      });
      return json({ prewarmed: false, reason: "start_failed" }, 502);
    }
    if (spareWorldMatches && capped) {
      host.ctx.waitUntil(
        prepareAgentSpare(host.env, ownerId, spareSource).catch(() => undefined),
      );
    }
    const startMs = Math.round(performance.now() - started);
    await handle
      .exec(SANDBOX_PAGE_CACHE_WARM_COMMAND)
      .catch(() => undefined);
    log("info", "orchestrator_container_prewarmed", {
      instanceSize: size,
      startMs,
    });
    return json({ prewarmed: true, alreadyRunning: false, startMs });
  } finally {
    if (orchestratorPrewarming.get(sessionKey) === sandboxId) {
      orchestratorPrewarming.delete(sessionKey);
    }
  }
};

export const acquireAgentContainerSlot = async (
  host: Pick<SessionSandboxHost, "env">,
  turn: TurnRequest,
  sandboxId: string,
  execution: TurnExecutionContext,
): Promise<void> => {
  if (turn.agentRole === "orchestrator") return;
  execution.assertActive();
  const slot = await acquireSharedAgentContainerSlot(
    host.env,
    turn.ownerId,
    sandboxId,
    agentTurnSessionId(turn.turnId),
  ).catch((error: unknown) => {
    throw error instanceof AgentContainerRefusedError
      ? new AgentTurnError(error.message)
      : error;
  });
  log("info", "agent_container_acquired", {
    threadId: turn.threadId,
    sandbox: sandboxId.slice(0, 16),
    running: slot.running,
  });
};

export const sandbox = (
  host: Pick<SessionSandboxHost, "env">,
  id: string,
  size: InstanceSize = "large",
  workload: SandboxWorkload = "world",
  world?: string,
  idleTimeoutMs: number | undefined = sandboxSleepAfterMs(host.env),
  owner?: string,
) =>
  sandboxHandle(
    host.env,
    { sandboxId: id, size, workload },
    idleTimeoutMs,
    world,
    owner,
  );

export const sandboxContainerRunning = async (
  _host: SessionSandboxHost,
  sandbox: ReturnType<BuildSessionInternals["sandbox"]>,
): Promise<boolean> => await agentContainerRunning(sandbox, log);

export const sandboxContainerState = async (
  _host: SessionSandboxHost,
  sandbox: ReturnType<BuildSessionInternals["sandbox"]>,
): Promise<AgentContainerState> => await agentContainerState(sandbox, log);

export const destroySandboxDurably = async (
  host: SessionSandboxHost,
  target: SandboxTarget,
  event: string,
  keepSnapshot: boolean,
): Promise<void> => {
  const now = Date.now();
  let debt!: SandboxDestroyDebt;
  await host.ctx.storage.transaction(async (txn) => {
    const pending = await readSandboxDestroyDebt(txn, target);
    // A pending destroy's disposition never turns from keeping the checkpoint to forgetting it.
    debt = pending
      ? { ...pending, keepSnapshot: pending.keepSnapshot || keepSnapshot }
      : createSandboxDestroyDebt(target, now, keepSnapshot);
    const debtKey = sandboxDestroyDebtKey(target);
    await txn.put(debtKey, debt);
    const existingAlarm = await txn.getAlarm();
    await txn.setAlarm(
      existingAlarm === null
        ? debt.nextAttemptAt
        : Math.min(existingAlarm, debt.nextAttemptAt),
    );
  });
  const sandbox = host.sandbox(target.sandboxId, target.size, target.workload);
  try {
    await withInfrastructureDeadline(
      sandbox.destroy({ keepSnapshot: debt.keepSnapshot }),
      30_000,
      "Sandbox destruction did not settle.",
    );
  } catch (error) {
    const advanced = advanceSandboxDestroyDebt(debt, Date.now());
    await persistSandboxDestroyDebt(host.ctx.storage, advanced);
    log("error", "sandbox_destroy_deferred", {
      lifecycleReason: event,
      workload: target.workload,
      instanceSize: target.size,
      attemptCount: advanced.attemptCount,
      retryDelayMs: Math.max(0, advanced.nextAttemptAt - Date.now()),
      ...sandboxLifecycleFailureFields(error),
    });
    throw new SandboxLifecycleDeferredError();
  }
  await clearSandboxDestroyDebt(host.ctx.storage, debt);
  log("info", "sandbox_destroyed", {
    lifecycleReason: event,
    workload: target.workload,
    instanceSize: target.size,
    attempts: debt.attemptCount + 1,
  });
};

export const retryDueSandboxDestroyDebts = async (
  host: SessionSandboxHost,
  now = Date.now(),
): Promise<void> => {
  const debts = await listSandboxDestroyDebts(host.ctx.storage);
  for (const debt of debts) {
    if (!isSandboxDestroyDue(debt, now)) continue;
    await host
      .destroySandboxDurably(debt.target, "alarm_retry", debt.keepSnapshot)
      .catch(() => undefined);
  }
};

export const scheduleSandboxDestroyDebtAlarm = async (
  host: SessionSandboxHost,
): Promise<void> => {
  const debts = await listSandboxDestroyDebts(host.ctx.storage);
  const next = debts.reduce<number | null>(
    (earliest, debt) =>
      earliest === null
        ? debt.nextAttemptAt
        : Math.min(earliest, debt.nextAttemptAt),
    null,
  );
  if (next === null) return;
  const existing = await host.ctx.storage.getAlarm();
  await host.ctx.storage.setAlarm(
    existing === null ? next : Math.min(existing, next),
  );
};

export const currentSandboxTarget = async (
  host: SessionSandboxHost,
): Promise<SandboxTarget | undefined> => {
  const [storedSandboxId, storedSize] = await Promise.all([
    host.ctx.storage.get<string>("sandboxId"),
    host.ctx.storage.get<InstanceSize>("sandboxSize"),
  ]);
  return storedSandboxId
    ? { sandboxId: storedSandboxId, size: storedSize ?? "large", workload: "world" }
    : undefined;
};

export const currentSandbox = async (host: SessionSandboxHost) => {
  const target = await host.currentSandboxTarget();
  return target
    ? host.sandbox(target.sandboxId, target.size, target.workload)
    : undefined;
};

export const terminateCurrentAgentSession = async (
  host: SessionSandboxHost,
  turn: TurnRequest,
): Promise<void> => {
  const target = await host.ctx.storage.transaction(async (txn) => {
    const markerKey =
      Number.isSafeInteger(turn.attemptGeneration) &&
      turn.attemptGeneration! >= 1
        ? agentExecutionMarkerKey(turn.turnId, turn.attemptGeneration!)
        : undefined;
    const [current, sandboxId, storedSize, executionMarker] = await Promise.all(
      [
        txn.get<TurnRequest>("turn"),
        txn.get<string>("sandboxId"),
        txn.get<InstanceSize>("sandboxSize"),
        markerKey
          ? txn.get<AgentExecutionMarker>(markerKey)
          : Promise.resolve(undefined),
      ],
    );
    if (!sandboxId || !exactTurnIdentityMatches(current, turn)) {
      return undefined;
    }
    const size = storedSize ?? ("large" as const);
    return {
      sandboxId,
      size,
      workload: "world" as const,
      sessionId: agentTurnSessionId(turn.turnId),
      daemonDirectory: attachedToolPaths({
        turnId: turn.turnId,
        attemptGeneration: turn.attemptGeneration ?? 1,
      }).directory,
      executorAdmitted:
        executionMarker?.schemaVersion === 1 &&
        executionMarker.turnId === turn.turnId &&
        executionMarker.attemptGeneration === turn.attemptGeneration &&
        executionMarker.sandboxId === sandboxId &&
        executionMarker.size === size,
    };
  });
  if (!target) return;
  await host.releaseAgentSessionResources({ ...target, warm: false });
};

export const releaseAgentSessionResources = async (
  host: SessionSandboxHost,
  target: {
    sandboxId: string;
    size: InstanceSize;
    workload: "world";
    sessionId: string;
    daemonDirectory: string;
    warm?: boolean;
    background?: Omit<SandboxBackgroundHold, "sandboxId" | "holder">;
  },
): Promise<void> => {
  const turn = await host.ctx.storage.get<TurnRequest>("turn");
  if (turn?.agentRole === "orchestrator") {
    const sessionKey = host.ctx.id.toString();
    if (target.warm === false) {
      orchestratorConfirmedRunning.delete(sessionKey);
    } else {
      orchestratorConfirmedRunning.set(sessionKey, {
        sandboxId: target.sandboxId,
        at: Date.now(),
      });
    }
  }
  await releaseAgentContainer({
    env: host.env,
    ...(turn?.ownerId ? { ownerId: turn.ownerId } : {}),
    sandbox: host.sandbox(
      target.sandboxId,
      target.size,
      target.workload,
      undefined,
      turnSleepAfterMs(host.env, turn),
    ),
    sandboxId: target.sandboxId,
    sessionId: target.sessionId,
    holder: target.sessionId,
    daemonDirectory: target.daemonDirectory,
    release:
      turn?.agentRole === "orchestrator"
        ? { warmMs: orchestratorSleepAfterMs(host.env), snapshot: false }
        : {
            warm: target.warm !== false,
            ...(target.background
              ? { background: { ...target.background, sandboxId: target.sandboxId, holder: target.sessionId } }
              : {}),
          },
    log,
  });
};
