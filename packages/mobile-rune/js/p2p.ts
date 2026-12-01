/// <reference path="./natives.d.ts" />
// The phone's direct device link (crate stella-p2p in the engine, `p2p.*` commands): a phone is a
// *device*. It pairs to a computer's Stella with the code that computer shows and then uses that
// computer's chat, with no account and no Stella server. The peer store and the computer link are
// the shared ones (contracts/p2p-device.ts): the chat layer reads a computer's chat through the
// cloud's conversation client over the link and sends through the same outbox, under the "p2p"
// authority (contracts/remote-conversations.ts). The host role (computer.ts) stays on computers.

import {
  P2P_CODE_PREFIX,
  parseRemoteConversationId,
  peerTag,
  type P2pApi,
  type P2pComputer,
  type P2pConversations,
  type P2pNodeEvent,
  type P2pPeers,
  type P2pStatus,
  type P2pTransport,
} from "@stella/contracts/p2p";
import { createComputerLink, createPeerStore, type ComputerLink, type LocalFileReader, type PeerStore } from "@stella/contracts/p2p-device";
import { provideRemoteConversations, type RemoteConversations } from "@stella/contracts/remote-conversations";
import { onEngineEvent, request } from "../../desktop-rune/host/bridge";

const env = __native.env;

/** The device key and the paired computers live in the app's private storage, out of Documents. */
const dataDir = (() => {
  const container = env.documents.replace(/\/Documents\/?$/, "");
  return env.platform === "ios" ? `${container}/Library/Application Support/p2p` : `${container}/p2p`;
})();

const deviceName = () => {
  const model = (env.model || "").trim();
  return model || (env.platform === "ios" ? "iPhone" : "Android phone");
};

let started: Promise<P2pStatus> | null = null;

const startLink = (): Promise<P2pStatus> =>
  (started ??= request<P2pStatus>("p2p.start", {
    dataDir,
    name: deviceName(),
    platform: env.platform,
    relay: env.env.STELLA_P2P_RELAY || "default",
    // A phone is never a computer: it doesn't answer nearby devices.
    discoverable: false,
    rendezvous: env.env.STELLA_P2P_RENDEZVOUS || "default",
  }).catch((error: unknown) => {
    started = null;
    throw error;
  }));

const transport: P2pTransport = {
  command: async <T>(name: string, args: Record<string, unknown> = {}) => {
    await startLink();
    return await request<T>(`p2p.${name}`, args);
  },
  on: (listener) => onEngineEvent("p2p", ({ t: _t, ...event }) => listener(event as P2pNodeEvent)),
};

/** QR codes and links carry `stella://p2p?c=<code>` (the crate's `pairing::URL_PREFIX`). */
const P2P_URL_PREFIX = "stella://p2p?c=";

/** A computer's short code: 9 Crockford base32 symbols, dashes optional (`K7M-Q2X-49P`). */
const SHORT_CODE = /^[0-9A-HJKMNP-TV-Z]{9}$/;

/**
 * What a person scanned, tapped or typed, as the crate's command for it: `stella://p2p?c=…`,
 * `stella-p2p1.…`, or a short code (packages/mobile's `parsePairInput`).
 */
export const pairingCommand = (input: string): { name: "pair" | "pair.short"; code: string } | null => {
  const text = input.replace(/\s+/g, "");
  if (!text) return null;
  if (text.startsWith(P2P_CODE_PREFIX)) return { name: "pair", code: text };
  if (/^stella:\/\/p2p\b/i.test(text)) {
    let code = "";
    try {
      code = new URL(text.replace(/^stella:\/\//i, "https://stella.invalid/")).searchParams.get("c")?.trim() ?? "";
    } catch {}
    return code.startsWith(P2P_CODE_PREFIX) ? { name: "pair", code } : null;
  }
  // Crockford: O reads as 0, I and L as 1.
  const short = text.replace(/-/g, "").toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
  return SHORT_CODE.test(short) ? { name: "pair.short", code: `${short.slice(0, 3)}-${short.slice(3, 6)}-${short.slice(6)}` } : null;
};

/** `stella://p2p?c=<code>`, from a QR code or a link. */
export const isPairingLink = (url: string): boolean => url.trim().toLowerCase().startsWith(P2P_URL_PREFIX);

const waitFor = <T>(promise: Promise<T>, ms: number) => Promise.race([promise, new Promise<null>((done) => setTimeout(() => done(null), ms))]);

const NO_PEERS: P2pPeers = { devices: [], computers: [] };

const base64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

/** A chunk of a file the link sends, read from disk on its own: the rest of the file is never held. */
const readFile: LocalFileReader = async (path, offset, length) => {
  const file = path.replace(/^file:\/\//, "");
  const size = __native.fileSize(file);
  const bytes = size < 0 ? null : __native.readFileRange(file, offset, Math.max(0, Math.min(length, size - offset)));
  if (!bytes) throw new Error("That file isn't on this phone anymore.");
  return { data: base64(bytes), size };
};

/** Which chat is each computer's own, by computer id. */
const CHATS_KEY = "stella-p2p-chats-v1";
const remembered = {
  load(): Record<string, string> {
    const saved = __native.storageGet(CHATS_KEY);
    if (saved) {
      try {
        return JSON.parse(saved) as Record<string, string>;
      } catch {}
    }
    // Before the shared link, the phone kept them in its link folder.
    const before = __native.readFile(`${dataDir}/chats.json`);
    if (!before) return {};
    try {
      return JSON.parse(new TextDecoder().decode(before)) as Record<string, string>;
    } catch {
      return {};
    }
  },
  save(chats: Record<string, string>) {
    __native.storageSet(CHATS_KEY, JSON.stringify(chats));
  },
};

const fromBase64 = (data: string): Uint8Array => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

/** Copies on this phone of files a computer's chat links to, by computer and path. */
const copies = new Map<string, Promise<string | null>>();
const localCopy = (link: ComputerLink, conversationId: string, path: string): Promise<string | null> => {
  const target = link.resolve(conversationId);
  if (!target) return Promise.resolve(null);
  const key = `${target.computer.id}\0${path}`;
  const known = copies.get(key);
  if (known) return known;
  if (!link.online(target.computer.id)) return Promise.resolve(null);
  const name = `${Date.now().toString(36)}-${(path.split("/").pop() ?? "file").replace(/[^\w.-]+/g, "_").slice(-80)}`;
  const copy = `${dataDir}/cache/${peerTag(target.computer.id)}/${name}`;
  const work = (async () => {
    // Each chunk goes to disk as it arrives, into a file that takes the copy's name once all of
    // it is there: a large video is never whole in memory, and a cut-off copy is never used.
    const part = `${copy}.part`;
    __native.removeFile(part);
    let written = 0;
    try {
      await link.download(conversationId, path, async (offset, data) => {
        if (offset !== written) throw new Error("The copy arrived out of order.");
        const bytes = fromBase64(data);
        if (!__native.appendFile(part, bytes)) throw new Error("The copy didn't save.");
        written += bytes.length;
      });
      if (written === 0 ? !__native.writeFile(copy, new Uint8Array()) : !__native.moveFile(part, copy)) throw new Error("The copy didn't save.");
    } catch (error) {
      __native.removeFile(part);
      throw error;
    }
    return copy;
  })().catch(() => {
    copies.delete(key);
    return null;
  });
  copies.set(key, work);
  return work;
};

let store: PeerStore | null = null;
let chats: ComputerLink | null = null;
let conversations: (P2pConversations & Pick<RemoteConversations, "subscribe" | "drive">) | null = null;
let markLoaded: () => void = () => {};
/** Settles once the paired computers have loaded (or the link failed to start). */
const loaded = new Promise<void>((done) => (markLoaded = done));
/** Watchers of the paired computers, kept before the link starts and moved onto its store. */
const watchers = new Set<() => void>();

// Starting the link opens its network endpoint, which on iOS asks for Local Network access, so it
// starts only once the phone has paired to a computer (this flag) or someone pairs one now.
const PAIRED_KEY = "stella-phone-p2p-paired";
const markPaired = (paired: boolean) => (paired ? __native.storageSet(PAIRED_KEY, "1") : __native.storageRemove(PAIRED_KEY));

/**
 * Whether the phone has paired to a computer, from the link's own list (peers.json), read without
 * starting the link. The flag is only a hint, for when that list can't be read: a pairing whose flag
 * was never written (or a flag a forget left behind) mustn't decide whether the link comes back.
 */
const pairedOnDisk = (): boolean => {
  const text = __native.readText(`${dataDir}/peers.json`);
  if (text === null) return Boolean(__native.storageGet(PAIRED_KEY));
  let paired: boolean;
  try {
    const peers = JSON.parse(text) as { computers?: unknown } | null;
    paired = Array.isArray(peers?.computers) && peers.computers.length > 0;
  } catch {
    // Damaged: the link itself sets it aside and says what it kept.
    paired = true;
  }
  markPaired(paired);
  return paired;
};

/** Starts the link once: the paired computers load and each one connects. */
function live() {
  if (store && chats) return { store, chats };
  store = createPeerStore(transport);
  chats = createComputerLink(transport, store, { remembered, readFile });
  const s = store;
  const link = chats;
  // Every `local_p2p-…` chat on the phone is a computer's (the phone keeps none of its own), so
  // the chat layer routes it over the link even before the paired computers have loaded.
  conversations = {
    owns: (conversationId) => parseRemoteConversationId(conversationId) !== null,
    channel: (conversationId) => link.channel(conversationId),
    async startTurn(conversationId, turn, signal?: AbortSignal, offered?: () => void) {
      await loaded;
      return await link.startTurn(conversationId, turn, signal, offered);
    },
    async cancelTurn(conversationId, stop, signal?: AbortSignal) {
      await loaded;
      return await link.cancelTurn(conversationId, stop, signal);
    },
    localCopy: (conversationId, path) => localCopy(link, conversationId, path),
    owner: (conversationId) => link.ownerFor(conversationId),
    // A computer's Drive files are read only from that computer; one no longer paired has none here.
    drive: (conversationId) => link.ownerFor(conversationId)?.client ?? null,
    // Until the paired computers have loaded, the chat's computer hasn't been reached either.
    away: (conversationId) => link.resolve(conversationId) === null || link.away(conversationId),
    subscribe: (listener) => s.subscribe(listener),
  };
  provideRemoteConversations(conversations);
  s.subscribe(() => {
    for (const watcher of watchers) watcher();
  });
  void startLink()
    .then(() => s.refresh())
    .finally(markLoaded)
    .then(() => {
      for (const computer of s.get().computers) void transport.command("computer.connect", { id: computer.id }).catch(() => undefined);
    })
    .catch((error: unknown) => console.error("[p2p] the device link didn't start:", error));
  return { store, chats };
}

/** The phone's `P2pApi`: a device's half (pairing to computers and using them). */
export const phoneP2p: P2pApi & { start(): void; resume(): void; loaded(): Promise<void> } = {
  start: () => void live(),
  /** Boot: the link comes back only on a phone that has paired to a computer. */
  get conversations() {
    live();
    return conversations!;
  },
  resume: () => {
    if (pairedOnDisk()) live();
  },
  loaded: () => {
    live();
    return loaded;
  },
  status: () => transport.command<P2pStatus>("status"),
  peers: () => store?.get() ?? NO_PEERS,
  subscribe: (listener) => {
    watchers.add(listener);
    return () => {
      watchers.delete(listener);
    };
  },
  createPairing: () => Promise.reject(new Error("A phone pairs to a computer; it doesn't offer codes.")),
  cancelPairing: async () => {},
  onPaired: () => () => {},
  revokeDevice: async () => {},
  // A phone shows no codes and answers no nearby devices: it pairs by a computer's code, and it
  // stays off the local network (iOS would ask for Local Network access).
  createShortCode: () => Promise.reject(new Error("A phone pairs to a computer; it doesn't offer codes.")),
  onShortCodeEnded: () => () => {},
  localNetwork: () => false,
  subscribeLocalNetwork: () => () => {},
  setLocalNetwork: async () => {},
  nearby: () => [],
  watchNearby: () => () => {},
  askNearby: () => Promise.reject(new Error("A phone pairs with a computer's code.")),
  confirmNearby: () => Promise.reject(new Error("A phone pairs with a computer's code.")),
  cancelNearby: () => {},
  onNearbyEnded: () => () => {},
  confirming: () => null,
  subscribeConfirming: () => () => {},
  allowNearby: async () => {},
  denyNearby: async () => {},
  async pair(input) {
    const { store, chats } = live();
    const command = pairingCommand(input);
    if (!command) throw new Error("That isn't a pairing code.");
    const paired = await transport.command<{ id: string }>(command.name, { code: command.code });
    markPaired(true);
    await store.refresh();
    await waitFor(chats.untilOnline(paired.id), 15_000);
    const computer = store.get().computers.find((c) => c.id === paired.id);
    if (!computer) throw new Error("Pairing didn't finish.");
    const hello = await chats.hello(computer).catch(() => null);
    return { computer, conversationId: hello?.conversationId ? chats.conversationFor(computer.id) : null };
  },
  // A forget that couldn't be saved throws with the computer kept (the link reconnects to it); the
  // list is read again either way, so the screen shows what the link holds.
  async forgetComputer(id) {
    const { store, chats } = live();
    try {
      await transport.command("computer.forget", { id });
      await chats.forget(id);
    } finally {
      await store.refresh();
      if (!store.get().computers.length) markPaired(false);
    }
  },
  async conversationFor(computerId) {
    const { store, chats } = live();
    const known = chats.conversationFor(computerId);
    if (known) return known;
    const computer = store.get().computers.find((c) => c.id === computerId);
    if (computer?.link.state === "online") await chats.hello(computer).catch(() => null);
    return chats.conversationFor(computerId);
  },
  computerForConversation(conversationId) {
    const parsed = parseRemoteConversationId(conversationId);
    return parsed ? (store?.get().computers.find((c) => peerTag(c.id) === parsed.tag) ?? null) : null;
  },
  retry(computerId) {
    void transport.command("computer.retry", computerId ? { id: computerId } : {}).catch(() => undefined);
  },
};

export type { P2pComputer };
