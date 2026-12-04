import { steadyNow } from "@stella/contracts/server-clock";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { Bus } from "@stella/node-shared/shared/dbus.js";
import { forkTimeoutFiber } from "../cli/effect-runtime.js";

const POLL_MS = 1_000;
const SIGNAL_DEBOUNCE_MS = 50;
const SYSTEM_BUS_SOCKET = "/run/dbus/system_bus_socket";
const LINUX_NETWORK_MATCH_RULES = [
  "type='signal',interface='org.freedesktop.NetworkManager'",
  "type='signal',interface='org.freedesktop.DBus.Properties',path_namespace='/org/freedesktop/NetworkManager'",
  "type='signal',interface='org.freedesktop.DBus.Properties',path_namespace='/org/freedesktop/network1'",
] as const;

export type NetworkChange = { at: number; lost: boolean };

const listeners = new Set<(change: NetworkChange) => void>();
let addresses: ReadonlySet<string> = new Set();
let cancelPoll: (() => void) | null = null;
let cancelDebounce: (() => void) | null = null;
let activeBus: Bus | null = null;
let watchGeneration = 0;

const routableAddresses = (): ReadonlySet<string> => {
  const found = new Set<string>();
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.address.startsWith("169.254.") || /^fe[89ab]/i.test(entry.address)) continue;
      found.add(`${name} ${entry.address}`);
    }
  }
  return found;
};

const checkNow = (): void => {
  const before = addresses;
  addresses = routableAddresses();
  const lost = [...before].some((address) => !addresses.has(address));
  const gained = [...addresses].some((address) => !before.has(address));
  if (!lost && !gained) return;
  const change: NetworkChange = { at: steadyNow(), lost };
  for (const listener of [...listeners]) listener(change);
};

const startPollFallback = (generation: number): void => {
  if (generation !== watchGeneration || listeners.size === 0 || cancelPoll) return;
  const poll = (): void => {
    if (generation !== watchGeneration || listeners.size === 0) {
      cancelPoll = null;
      return;
    }
    cancelPoll = forkTimeoutFiber(POLL_MS, poll);
    checkNow();
  };
  cancelPoll = forkTimeoutFiber(POLL_MS, poll);
};

const scheduleSignalCheck = (generation: number): void => {
  if (generation !== watchGeneration || listeners.size === 0) return;
  if (cancelDebounce) return;
  cancelDebounce = forkTimeoutFiber(SIGNAL_DEBOUNCE_MS, () => {
    cancelDebounce = null;
    if (generation !== watchGeneration || listeners.size === 0) return;
    checkNow();
  });
};

const startLinuxDbusWatch = (generation: number): boolean => {
  if (process.platform !== "linux" || !existsSync(SYSTEM_BUS_SOCKET)) {
    return false;
  }
  void (async () => {
    let bus: Bus | null = null;
    try {
      bus = await Bus.connect(`unix:path=${SYSTEM_BUS_SOCKET}`);
      bus.unref();
      if (generation !== watchGeneration || listeners.size === 0) {
        bus.close();
        return;
      }
      bus.onSignal(() => scheduleSignalCheck(generation));
      bus.onClose(() => {
        if (activeBus === bus) activeBus = null;
        if (generation === watchGeneration && listeners.size > 0) {
          checkNow();
          startPollFallback(generation);
        }
      });
      await Promise.all(LINUX_NETWORK_MATCH_RULES.map((rule) => bus!.addMatch(rule)));
      if (generation !== watchGeneration || listeners.size === 0) {
        bus.close();
        return;
      }
      activeBus = bus;
      checkNow();
    } catch {
      bus?.close();
      if (generation === watchGeneration && listeners.size > 0) {
        startPollFallback(generation);
      }
    }
  })();
  return true;
};

export const watchNetwork = (listener: (change: NetworkChange) => void): (() => void) => {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty) {
    watchGeneration += 1;
    const generation = watchGeneration;
    addresses = routableAddresses();
    if (!startLinuxDbusWatch(generation)) {
      startPollFallback(generation);
    }
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    watchGeneration += 1;
    cancelPoll?.();
    cancelPoll = null;
    cancelDebounce?.();
    cancelDebounce = null;
    activeBus?.close();
    activeBus = null;
  };
};
