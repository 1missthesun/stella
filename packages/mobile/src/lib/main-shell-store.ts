import { useCallback, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { AutomaticExecutionTarget } from "./execution-placement";
import type { StoredPhoneAccess } from "./phone-access";
import type { ModelSettings } from "./use-cloud-model-settings";
import type { ChatArtifact, MobileTask } from "../types";

export type ActivityHubData = {
  tasks: MobileTask[];
  artifacts: ChatArtifact[];
  access: StoredPhoneAccess | null;
  conversationId?: string | null;
  revision?: string | null;
};

export type ComputerControl = {
  access: StoredPhoneAccess | null;
  pairedDesktops: StoredPhoneAccess[];
  platformLabel: string;
  statusLabel: string;
  statusAvailable: boolean | null;
  connecting: boolean;
  onRepaired: (access: StoredPhoneAccess) => void;
  executionTarget: AutomaticExecutionTarget;
  onExecutionTargetChange: (target: AutomaticExecutionTarget) => void;
  model: {
    label: string;
    settings: ModelSettings;
  } | null;
};

export type BackOverride = {
  label: string;
  onPress: () => void;
  title?: string;
  onReset?: () => void;
};

type ShellState = {
  activity: ActivityHubData | null;
  computer: ComputerControl | null;
  back: BackOverride | null;
  accessory: ReactNode;
};

const EMPTY_STATE: ShellState = {
  activity: null,
  computer: null,
  back: null,
  accessory: null,
};

let state: ShellState = EMPTY_STATE;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * Each open chat's hub, oldest first; the newest one shows. A paired computer's chat opened over the
 * account's covers it, and closing it brings the account's back instead of clearing it.
 */
const hubs: { owner: string; data: ActivityHubData }[] = [];

export function publishActivityHub(next: ActivityHubData | null, owner = "account"): void {
  const index = hubs.findIndex((hub) => hub.owner === owner);
  if (next === null) {
    if (index >= 0) hubs.splice(index, 1);
  } else if (index >= 0) {
    hubs[index] = { owner, data: next };
  } else {
    hubs.push({ owner, data: next });
  }
  const shown = hubs.at(-1)?.data ?? null;
  if (state.activity === shown) return;
  state = { ...state, activity: shown };
  emit();
}

export function publishComputerControl(next: ComputerControl | null): void {
  if (state.computer === next) return;
  state = { ...state, computer: next };
  emit();
}

export function publishBackOverride(next: BackOverride | null): void {
  if (state.back === next) return;
  state = { ...state, back: next };
  emit();
}

export function publishTopBarAccessory(next: ReactNode): void {
  if (state.accessory === next) return;
  state = { ...state, accessory: next };
  emit();
}

const readAccessory = () => state.accessory;
export function useTopBarAccessory(): ReactNode {
  return useSyncExternalStore(subscribe, readAccessory, readAccessory);
}

const readBack = () => state.back;
export function useBackOverride(): BackOverride | null {
  return useSyncExternalStore(subscribe, readBack, readBack);
}

const readActivity = () => state.activity;
const readComputer = () => state.computer;

export function useActivityHub(): ActivityHubData | null {
  return useSyncExternalStore(subscribe, readActivity, readActivity);
}

export function useActivityHubSelector<T>(
  select: (hub: ActivityHubData | null) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{ hub: ActivityHubData | null; value: T } | null>(null);
  const read = useCallback(() => {
    const hub = state.activity;
    const cached = cache.current;
    if (cached && cached.hub === hub) return cached.value;
    const value = select(hub);
    if (cached && isEqual(cached.value, value)) {
      cache.current = { hub, value: cached.value };
      return cached.value;
    }
    cache.current = { hub, value };
    return value;
  }, [isEqual, select]);
  return useSyncExternalStore(subscribe, read, read);
}

export function useComputerControl(): ComputerControl | null {
  return useSyncExternalStore(subscribe, readComputer, readComputer);
}
