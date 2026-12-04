import { useEffect, useMemo } from "react";
import { useDesktopAuthSession } from "@/global/auth/services/auth-session";
import type { CloudExecutionSelection } from "@stella/contracts/agent-engine";
import { isUnsupportedEngineCall } from "@stella/contracts/backend/engines";
import type { LocalModelPreferences } from "@stella/contracts/desktop/desktop-types";
import {
  cloudEnginesApi,
  useAccountProviders,
  useCloudEngines,
} from "./cloud-engines-api";
import { runAfterSignIn } from "@/global/auth/sign-in-then";
import { uiState } from "@/platform/ui-state";
import { BackendRequestError } from "@stella/contracts/backend/client";
import { publishCloudExecutionSelection } from "./cloud-execution-store";
import {
  cloudExecutionFromLocal,
  localPatchForCloudExecution,
  sameCloudExecution,
} from "./cloud-model-selection-mirror";

const LOCAL_PREFERENCES_CHANGED_EVENT = "stella:local-model-preferences-changed";

const system = () => window.desktop?.system;

const readLocal = async (): Promise<LocalModelPreferences | null> =>
  (await system()?.getLocalModelPreferences?.()) ?? null;

type ServerSelection = {
  execution: CloudExecutionSelection;
  selectedAt: number | null | undefined;
  unreadable: boolean;
};

const PENDING_PICK_RETRY_MS = 30_000;
const PENDING_PICK_RETRY_MAX_MS = 10 * 60_000;

const isStellaDefault = (execution: CloudExecutionSelection): boolean =>
  execution.engine === "stella" && execution.model === "stella/default";

const sameModel = (left: CloudExecutionSelection, right: CloudExecutionSelection): boolean =>
  left.engine === right.engine && left.provider === right.provider && left.model === right.model;

type PendingPick = { execution: CloudExecutionSelection; pickedAt: number };

/** The account's choice as this computer last agreed with it, and the preferences revision that holds it. */
type Reconciled = { execution: CloudExecutionSelection | null; revision: number };

export type AccountModelInitialization = "seeded" | "kept" | "unsupported" | "unavailable";

type SelectionController = ReturnType<typeof createSelectionController>;

let activeController: SelectionController | null = null;

const createSelectionController = (accountId: string) => {
  const pendingKey = `stella:model-pick-pending:${accountId}`;
  const localOnlyKey = `stella:model-pick-local-only:${accountId}`;
  const reconciledKey = `stella:model-pick-reconciled:${accountId}`;
  let reconciled: Reconciled | null = (() => {
    try {
      const raw = uiState.getItem(reconciledKey);
      return raw ? (JSON.parse(raw) as Reconciled) : null;
    } catch {
      return null;
    }
  })();
  let accountProviders: ReadonlySet<string> = new Set();
  let lastServer: ServerSelection | null = null;
  /** The account holds a pick this version can't read: only a pick of a model made here replaces it. */
  let accountUnreadable = false;
  let queue: Promise<void> = Promise.resolve();
  let disposed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Failed pushes in a row: each try again waits twice as long (jittered), up to PENDING_PICK_RETRY_MAX_MS. */
  let retryAttempts = 0;

  const readPending = (): PendingPick | null => {
    try {
      const raw = uiState.getItem(pendingKey);
      return raw ? (JSON.parse(raw) as PendingPick) : null;
    } catch {
      return null;
    }
  };

  const enqueue = <T,>(step: () => Promise<T>): Promise<T | undefined> => {
    const run = queue.then(() => (disposed ? undefined : step()));
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const schedule = (step: () => Promise<void>) => {
    void enqueue(step).catch(() => undefined);
  };

  const derive = (local: LocalModelPreferences) =>
    cloudExecutionFromLocal(local, accountProviders);

  const settle = (execution: CloudExecutionSelection | null, revision: number) => {
    reconciled = { execution, revision };
    uiState.setItem(reconciledKey, JSON.stringify(reconciled));
  };

  /** A choice was saved on this computer since it last agreed with the account (even while this bridge wasn't running). */
  const changedHere = (local: LocalModelPreferences): boolean => {
    if (!reconciled || local.modelRevision === reconciled.revision) return false;
    const current = derive(local);
    return !(current && reconciled.execution && sameCloudExecution(current, reconciled.execution));
  };

  const scheduleRetry = () => {
    if (retryTimer !== null || disposed) return;
    const ceiling = Math.min(PENDING_PICK_RETRY_MAX_MS, PENDING_PICK_RETRY_MS * 2 ** retryAttempts);
    retryAttempts += 1;
    retryTimer = globalThis.setTimeout(() => {
      retryTimer = null;
      schedule(async () => {
        const local = await readLocal();
        if (local && readPending()) await pushLocal(local);
      });
    }, ceiling / 2 + Math.random() * (ceiling / 2));
  };

  /**
   * Saves `patch` on this computer only while it still holds `local`. When anything was saved since,
   * a newer model choice made here wins (it goes to the account, from `local`'s choice as its base);
   * any other change (voice, memory) only means trying again on the fresh preferences.
   */
  const writeAt = async (
    local: LocalModelPreferences,
    patchFor: (local: LocalModelPreferences) => Partial<LocalModelPreferences>,
    accountHolds: CloudExecutionSelection,
  ): Promise<void> => {
    for (let base = local; !disposed; ) {
      const written = await system()?.setLocalModelPreferencesAt?.(patchFor(base), base.modelRevision);
      if (!written) return;
      if (written.applied) {
        settle(derive(written.preferences) ?? accountHolds, written.preferences.modelRevision);
        window.dispatchEvent(new CustomEvent(LOCAL_PREFERENCES_CHANGED_EVENT));
        return;
      }
      const fresh = await readLocal();
      if (!fresh) return;
      const before = derive(base);
      const now = derive(fresh);
      if (!(before && now && sameCloudExecution(before, now))) {
        settle(before, base.modelRevision);
        await pushLocal(fresh);
        return;
      }
      base = fresh;
    }
  };

  /** This computer follows the account's `execution`, unless a choice made here since `local` was read is newer. */
  const adopt = async (local: LocalModelPreferences, execution: CloudExecutionSelection) => {
    const current = derive(local);
    const target = derive({ ...local, ...localPatchForCloudExecution(local, execution) });
    if (current && target && sameCloudExecution(current, target)) {
      settle(current, local.modelRevision);
      return;
    }
    await writeAt(local, (base) => localPatchForCloudExecution(base, execution), target ?? execution);
  };

  const pushLocal = async (local: LocalModelPreferences) => {
    const derived = derive(local);
    if (disposed) return;
    if (!derived) {
      uiState.setItem(localOnlyKey, String(Date.now()));
      return;
    }
    uiState.removeItem(localOnlyKey);
    const pending = readPending();
    const known = reconciled?.execution ?? null;
    if (!pending && known && sameCloudExecution(derived, known)) {
      settle(known, local.modelRevision);
      return;
    }
    const keepAccountPick = () => {
      settle(derived, local.modelRevision);
      const latest = readPending();
      if (latest && sameCloudExecution(latest.execution, derived)) uiState.removeItem(pendingKey);
    };
    const effortOnly = known !== null && sameModel(known, derived);
    if (accountUnreadable && (known === null || effortOnly)) {
      keepAccountPick();
      return;
    }
    if (!pending || !sameCloudExecution(pending.execution, derived)) {
      uiState.setItem(
        pendingKey,
        JSON.stringify({ execution: derived, pickedAt: Date.now() }),
      );
    }
    publishCloudExecutionSelection(derived);
    let accountHolds = derived;
    try {
      if (effortOnly) {
        const held = await setEffort(derived);
        if (!held) {
          accountUnreadable = true;
          keepAccountPick();
          return;
        }
        accountHolds = held;
      } else {
        await cloudEnginesApi.setExecution(derived);
        accountUnreadable = false;
      }
    } catch (error) {
      if (error instanceof BackendRequestError && error.code === "BAD_REQUEST") {
        uiState.removeItem(pendingKey);
        uiState.setItem(localOnlyKey, String(Date.now()));
        return;
      }
      scheduleRetry();
      throw error;
    }
    retryAttempts = 0;
    settle(accountHolds, local.modelRevision);
    const latest = readPending();
    if (latest && sameCloudExecution(latest.execution, derived)) {
      uiState.removeItem(pendingKey);
    }
    if (!sameCloudExecution(accountHolds, derived)) {
      const fresh = await readLocal();
      if (fresh && changedHere(fresh)) await pushLocal(fresh);
      else if (fresh) await adopt(fresh, accountHolds);
    }
  };

  /**
   * An effort change goes onto the model the account holds when it arrives, which may be newer than this one.
   * Null when the account refuses it because its pick can't be read here.
   */
  const setEffort = async (derived: CloudExecutionSelection): Promise<CloudExecutionSelection | null> => {
    try {
      return (await cloudEnginesApi.setReasoningEffort(derived.reasoningEffort)).selection;
    } catch (error) {
      if (error instanceof BackendRequestError && error.code === "CONFLICT") return null;
      if (!isUnsupportedEngineCall(error)) throw error;
      await cloudEnginesApi.setExecution(derived);
      return derived;
    }
  };

  /**
   * Saves `target` as the account's choice only if it has none; whichever choice the account holds
   * after that is this computer's too. `patchFor` (when given) is the change to this computer that makes it `target`.
   */
  const seed = async (
    local: LocalModelPreferences,
    target: CloudExecutionSelection,
    patchFor: ((local: LocalModelPreferences) => Partial<LocalModelPreferences>) | null,
  ): Promise<AccountModelInitialization> => {
    let written;
    try {
      written = await cloudEnginesApi.setExecutionIfUnpicked(target);
    } catch (error) {
      if (!isUnsupportedEngineCall(error)) throw error;
      settle(derive(local), local.modelRevision);
      return "unsupported";
    }
    if (!written.applied) {
      if (written.selection) await adopt(local, written.selection);
      else settle(derive(local), local.modelRevision);
      return "kept";
    }
    publishCloudExecutionSelection(target);
    if (patchFor) await writeAt(local, patchFor, target);
    else settle(target, local.modelRevision);
    return "seeded";
  };

  const applyServer = async ({ execution, selectedAt, unreadable }: ServerSelection) => {
    accountUnreadable = unreadable;
    const local = await readLocal();
    if (!local || disposed) return;
    const localOnlyAt = Number(uiState.getItem(localOnlyKey));
    if (localOnlyAt > 0 && (typeof selectedAt !== "number" || selectedAt <= localOnlyAt)) {
      return;
    }
    const pending = readPending();
    if (pending) {
      if (!(typeof selectedAt === "number" && selectedAt > pending.pickedAt)) {
        await pushLocal(local);
        return;
      }
      uiState.removeItem(pendingKey);
    } else if (selectedAt === null) {
      const own = derive(local);
      if (own && !isStellaDefault(own)) await seed(local, own, null);
      else settle(own, local.modelRevision);
      return;
    } else if (changedHere(local) && !(typeof selectedAt === "number" && selectedAt > local.modelChangedAt)) {
      await pushLocal(local);
      return;
    }
    if (unreadable) {
      settle(derive(local), local.modelRevision);
      return;
    }
    await adopt(local, execution);
  };

  return {
    setAccountProviders(next: ReadonlySet<string>) {
      accountProviders = next;
    },
    serverSelection(next: ServerSelection) {
      if (
        lastServer &&
        lastServer.selectedAt === next.selectedAt &&
        lastServer.unreadable === next.unreadable &&
        sameCloudExecution(lastServer.execution, next.execution)
      ) {
        return;
      }
      lastServer = next;
      schedule(() => applyServer(next));
    },
    whenSettled(action: () => void) {
      schedule(async () => action());
    },
    localChanged() {
      schedule(async () => {
        const local = await readLocal();
        if (local) await pushLocal(local);
      });
    },
    async initialize(
      choose: (local: LocalModelPreferences) => Partial<LocalModelPreferences> | null,
    ): Promise<AccountModelInitialization> {
      const outcome = await enqueue(async (): Promise<AccountModelInitialization> => {
        const local = await readLocal();
        const patch = local ? choose(local) : null;
        const target = local && patch ? derive({ ...local, ...patch }) : null;
        if (!local || !patch || !target) return "kept";
        return await seed(local, target, (base) => choose(base) ?? localPatchForCloudExecution(base, target));
      });
      return outcome ?? "unavailable";
    },
    dispose() {
      disposed = true;
      if (retryTimer !== null) globalThis.clearTimeout(retryTimer);
    },
  };
};

/**
 * Gives an account with no model choice this computer's `choose` change, atomically: a choice
 * any device saves first stays, and this computer follows it instead. Signed out (or without the
 * bridge) it is "unavailable" and the caller changes only this computer.
 */
export const initializeAccountModel = async (
  choose: (local: LocalModelPreferences) => Partial<LocalModelPreferences> | null,
): Promise<AccountModelInitialization> =>
  activeController ? await activeController.initialize(choose) : "unavailable";

export function CloudModelSelectionBridge() {
  const session = useDesktopAuthSession();
  const accountId =
    (session.data as { user?: { id?: string } } | null | undefined)?.user?.id?.trim() ||
    null;
  const hasLocalRuntime = Boolean(
    window.desktop?.system?.setLocalModelPreferencesAt,
  );
  const enabled = accountId !== null && hasLocalRuntime;
  const connections = useCloudEngines(enabled);
  const providers = useAccountProviders(enabled);

  const controller = useMemo(
    () => (accountId && hasLocalRuntime ? createSelectionController(accountId) : null),
    [accountId, hasLocalRuntime],
  );
  useEffect(() => {
    if (!controller) return;
    activeController = controller;
    return () => {
      if (activeController === controller) activeController = null;
      controller.dispose();
    };
  }, [controller]);

  const providerList = providers?.providers;
  const connectedProviders = useMemo(
    () =>
      new Set(
        (providerList ?? [])
          .filter((provider) => provider.connection?.status === "ok")
          .map((provider) => provider.id),
      ),
    [providerList],
  );
  useEffect(() => {
    controller?.setAccountProviders(connectedProviders);
  }, [controller, connectedProviders]);

  const execution = connections?.selection ?? connections?.execution;
  const selectedAt = connections?.selectedAt;
  const unreadable = connections?.selectionUnreadable === true;
  const loaded = connections !== undefined;

  useEffect(() => {
    if (!controller || !loaded || !execution) return;
    controller.serverSelection({ execution, selectedAt, unreadable });
  }, [controller, loaded, execution, selectedAt, unreadable]);

  useEffect(() => {
    if (!controller || !loaded) return;
    controller.whenSettled(runAfterSignIn);
  }, [controller, loaded]);

  useEffect(() => {
    if (!controller || !loaded) return;
    const onLocalChange = () => controller.localChanged();
    window.addEventListener(LOCAL_PREFERENCES_CHANGED_EVENT, onLocalChange);
    return () =>
      window.removeEventListener(LOCAL_PREFERENCES_CHANGED_EVENT, onLocalChange);
  }, [controller, loaded]);

  return null;
}
