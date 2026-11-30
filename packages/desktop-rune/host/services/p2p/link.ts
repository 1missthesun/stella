// This computer's device link: the engine's `p2p.*` commands (crate stella-p2p) as a P2pTransport,
// and its settings and files on this computer.

import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { P2pNodeEvent, P2pStatus, P2pTransport } from "@stella/contracts/p2p";
import { onEngineEvent, request } from "../../bridge";

export const p2pDataDir = () => join(process.env.STELLA_DATA_DIR || join(homedir(), ".stella"), "p2p");

export const computerName = () => {
  const name = (process.env.STELLA_P2P_NAME || hostname().replace(/\.local$/i, "")).trim();
  return name || "Computer";
};

let started: Promise<P2pStatus> | null = null;

export const engineTransport: P2pTransport = {
  command: async <T>(name: string, args: Record<string, unknown> = {}) => {
    await startLink();
    return await request<T>(`p2p.${name}`, args);
  },
  on: (listener) => onEngineEvent("p2p", ({ t: _t, ...event }) => listener(event as P2pNodeEvent)),
};

export const startLink = (): Promise<P2pStatus> =>
  (started ??= request<P2pStatus>("p2p.start", {
    dataDir: p2pDataDir(),
    name: computerName(),
    platform: process.platform,
    relay: process.env.STELLA_P2P_RELAY || "default",
  }).catch((error: unknown) => {
    started = null;
    throw error;
  }));

export { createPeerStore, type PeerStore } from "@stella/contracts/p2p-device";
