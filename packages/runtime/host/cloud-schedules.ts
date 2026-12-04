import { createHash, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import type { BackendClient } from "@stella/contracts/backend/client";
import type { ScheduleRow } from "@stella/contracts/backend/schedules";
import {
  cloudEventSourceOf,
  cronJobOfScheduleRow as toCronJob,
  scheduleKindOf as kindFor,
  schedulePromptOf as promptFor,
  scheduleUpdateArgsOf,
  scheduleWatchFieldsOf as watchFields,
} from "@stella/contracts/schedule-records";
import type {
  LocalCronJobCreateInput,
  LocalCronJobRecord,
  LocalCronJobUpdatePatch,
} from "@stella/contracts/scheduling";

export const isCloudScheduleId = (id: string): boolean => id.startsWith("sch-");

export const isCloudSchedulePayload = (
  payload: LocalCronJobCreateInput["payload"],
): boolean =>
  payload.kind === "notify" ||
  payload.kind === "task" ||
  (payload.kind === "watch" &&
    !payload.scriptPath &&
    (Boolean(payload.script) || cloudEventSourceOf(payload) !== undefined));

const LIST_TIMEOUT_MS = 15_000;

const requestIdFor = (...parts: unknown[]): string =>
  `desk-${createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 40)}`;

const readSchedules = async (client: BackendClient): Promise<ScheduleRow[]> => {
  let unsubscribe: (() => void) | undefined;
  try {
    return await Effect.runPromise(
      Effect.callback<ScheduleRow[], Error>((resume) => {
        unsubscribe = client.watch(
          "schedules.list",
          {},
          (rows) => resume(Effect.succeed(rows)),
          (error) => resume(Effect.fail(error)),
        );
      }).pipe(
        Effect.timeoutOrElse({
          duration: LIST_TIMEOUT_MS,
          orElse: () => Effect.fail(new Error("Schedules took too long to load.")),
        }),
      ),
    );
  } finally {
    unsubscribe?.();
  }
};

const sampleFoundOf = (
  row: { check?: { ok: boolean; found?: string } },
  testEvent: unknown,
): { sampleFound?: string } =>
  testEvent !== undefined && row.check?.ok ? { sampleFound: row.check.found ?? "" } : {};

export type CloudSchedules = ReturnType<typeof createCloudSchedules>;

export const createCloudSchedules = (options: {
  getClient: () => BackendClient | null;
  getDeviceId: () => string | undefined;
}) => {
  // Shares one live schedules.list subscription and caches its latest snapshot so list()
  // does not open and tear down a brand-new backend watch on every read.
  type LiveWatchState = {
    client: BackendClient;
    unsubscribe: () => void;
    listeners: Set<() => void>;
    rows: ScheduleRow[] | null;
    jobs: LocalCronJobRecord[] | null;
    errored: boolean;
    initialWaiters: Array<{
      resolve: (rows: ScheduleRow[]) => void;
      reject: (error: Error) => void;
    }>;
  };
  let live: LiveWatchState | null = null;
  let inFlightRead: { client: BackendClient; promise: Promise<ScheduleRow[]> } | null = null;

  const client = (): BackendClient => {
    const backend = options.getClient();
    if (!backend) {
      throw new Error("Sign in to Stella to use schedules.");
    }
    return backend;
  };

  const upsertCachedRow = (backend: BackendClient, row: ScheduleRow) => {
    if (!live || live.client !== backend || live.rows === null) return;
    const next = live.rows.slice();
    const index = next.findIndex((entry) => entry.scheduleId === row.scheduleId);
    if (index >= 0) next[index] = row;
    else next.push(row);
    live.rows = next;
    live.jobs = null;
  };

  const removeCachedRow = (backend: BackendClient, scheduleId: string) => {
    if (!live || live.client !== backend || live.rows === null) return;
    const next = live.rows.filter((entry) => entry.scheduleId !== scheduleId);
    if (next.length !== live.rows.length) {
      live.rows = next;
      live.jobs = null;
    }
  };

  const cachedJobsOf = (state: LiveWatchState): LocalCronJobRecord[] => {
    if (!state.jobs) {
      state.jobs = (state.rows ?? []).map(toCronJob);
    }
    return state.jobs.slice();
  };

  const waitForInitialLiveSnapshot = (state: LiveWatchState): Promise<ScheduleRow[]> =>
    Effect.runPromise(
      Effect.callback<ScheduleRow[], Error>((resume) => {
        if (state.rows !== null) {
          resume(Effect.succeed(state.rows));
          return;
        }
        const waiter = {
          resolve: (rows: ScheduleRow[]) => resume(Effect.succeed(rows)),
          reject: (error: Error) => resume(Effect.fail(error)),
        };
        state.initialWaiters.push(waiter);
        return Effect.sync(() => {
          const idx = state.initialWaiters.indexOf(waiter);
          if (idx >= 0) state.initialWaiters.splice(idx, 1);
        });
      }).pipe(
        Effect.timeoutOrElse({
          duration: LIST_TIMEOUT_MS,
          orElse: () => Effect.fail(new Error("Schedules took too long to load.")),
        }),
      ),
    );

  const list = async (): Promise<LocalCronJobRecord[]> => {
    const backend = options.getClient();
    if (!backend) return [];
    if (live && live.client === backend) {
      if (live.rows !== null) return cachedJobsOf(live);
      if (!live.errored) {
        const currentLive = live;
        try {
          const rows = await waitForInitialLiveSnapshot(currentLive);
          return currentLive === live && currentLive.rows === rows
            ? cachedJobsOf(currentLive)
            : rows.map(toCronJob);
        } catch {
          // Fall through to a direct one-shot read if the live watch closed or errored.
        }
      }
    }
    if (inFlightRead && inFlightRead.client === backend) {
      return (await inFlightRead.promise).map(toCronJob);
    }
    const promise = readSchedules(backend).finally(() => {
      if (inFlightRead?.promise === promise) inFlightRead = null;
    });
    inFlightRead = { client: backend, promise };
    return (await promise).map(toCronJob);
  };

  const add = async (
    input: LocalCronJobCreateInput,
  ): Promise<LocalCronJobRecord> => {
    const backend = client();
    const prompt = promptFor(input.payload);
    const deviceId = options.getDeviceId();
    // The cloud's `description` is the name; `about` is the one-line description.
    const description = input.name || input.description;
    const about = input.name ? input.description?.trim() : undefined;
    const row = await backend.call("schedules.create", {
      requestId: `desk-${randomUUID()}`,
      kind: kindFor(input.payload),
      ...watchFields(input.payload),
      prompt,
      ...(cloudEventSourceOf(input.payload) ? {} : { schedule: input.schedule }),
      ...(description ? { description } : {}),
      ...(about ? { about } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(deviceId ? { targetDeviceId: deviceId } : {}),
      ...(input.createdByThreadId ? { createdByThreadId: input.createdByThreadId } : {}),
      ...(input.testEvent !== undefined ? { testEvent: input.testEvent } : {}),
    });
    upsertCachedRow(backend, row);
    // A secret Stella made for the sender, and what the script found in a sample, are on this answer only.
    const made = { ...(row.secret ? { secret: row.secret } : {}), ...sampleFoundOf(row, input.testEvent) };
    if (input.enabled === false) {
      return { ...((await update(row.scheduleId, { enabled: false })) ?? toCronJob(row)), ...made };
    }
    return { ...toCronJob(row), ...made };
  };

  const update = async (
    jobId: string,
    patch: LocalCronJobUpdatePatch,
  ): Promise<LocalCronJobRecord | null> => {
    const backend = client();
    const args = scheduleUpdateArgsOf(jobId, patch);
    const row = await backend.call("schedules.update", {
      requestId: requestIdFor("update", args, Date.now()),
      ...args,
      ...(patch.testEvent !== undefined ? { testEvent: patch.testEvent } : {}),
    });
    upsertCachedRow(backend, row);
    return {
      ...toCronJob(row),
      ...(row.secret ? { secret: row.secret } : {}),
      ...sampleFoundOf(row, patch.testEvent),
    };
  };

  const remove = async (jobId: string): Promise<boolean> => {
    const backend = client();
    await backend.call("schedules.remove", {
      requestId: requestIdFor("remove", jobId),
      scheduleId: jobId,
    });
    removeCachedRow(backend, jobId);
    return true;
  };

  /** One by id, including one that already ran, which the list leaves out. */
  const get = async (jobId: string): Promise<LocalCronJobRecord | null> => {
    const backend = options.getClient();
    if (!backend) return null;
    const row = await backend.call("schedules.get", { scheduleId: jobId });
    return row ? toCronJob(row) : null;
  };

  const runNow = async (jobId: string): Promise<boolean> => {
    await client().call("schedules.runNow", { scheduleId: jobId });
    return true;
  };

  const detachLive = (state: LiveWatchState) => {
    if (live === state) live = null;
    const waiters = state.initialWaiters.splice(0, state.initialWaiters.length);
    for (const waiter of waiters) {
      waiter.reject(new Error("Schedule subscription closed."));
    }
    state.unsubscribe();
  };

  const subscribe = (onChange: () => void): (() => void) => {
    const backend = options.getClient();
    if (!backend) return () => {};
    if (live && live.client === backend) {
      const shared = live;
      shared.listeners.add(onChange);
      return () => {
        shared.listeners.delete(onChange);
        if (shared.listeners.size === 0) detachLive(shared);
      };
    }
    if (live) detachLive(live);
    const state: LiveWatchState = {
      client: backend,
      unsubscribe: () => {},
      listeners: new Set([onChange]),
      rows: null,
      jobs: null,
      errored: false,
      initialWaiters: [],
    };
    live = state;
    state.unsubscribe = backend.watch(
      "schedules.list",
      {},
      (rows) => {
        if (live !== state) return;
        state.errored = false;
        state.rows = rows;
        state.jobs = null;
        if (state.initialWaiters.length > 0) {
          const waiters = state.initialWaiters.splice(0, state.initialWaiters.length);
          for (const waiter of waiters) waiter.resolve(rows);
        }
        for (const listener of [...state.listeners]) {
          listener();
        }
      },
      (error) => {
        if (live !== state) return;
        state.errored = true;
        state.rows = null;
        state.jobs = null;
        if (state.initialWaiters.length > 0) {
          const waiters = state.initialWaiters.splice(0, state.initialWaiters.length);
          for (const waiter of waiters) waiter.reject(error);
        }
      },
    );
    return () => {
      state.listeners.delete(onChange);
      if (state.listeners.size === 0) detachLive(state);
    };
  };

  return { list, get, add, update, remove, runNow, subscribe };
};
