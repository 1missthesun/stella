// The device link in the windowed app: this computer serves the devices paired to it, reaches the
// computers it paired to, and the UI gets both through `stella.host.p2p`.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, open, rename, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PiChatEventsPayload, PiChatRequest, PiJournalRequest } from "@stella/contracts/pi-chat";
import { parseRemoteConversationId, peerTag, type P2pApi, type P2pDevice, type P2pPairing, type P2pPeers, type P2pStatus } from "@stella/contracts/p2p";
import { createComputerLink, createPeerStore, type ComputerLink, type PeerStore } from "@stella/contracts/p2p-device";
import { mainContext } from "../main-context";
import type { ElectronApi } from "../renderer-api";
import { serveDevices } from "./computer";
import { computerName, engineTransport, p2pDataDir, startLink } from "./link";

type Runner = {
  piChat(request: PiChatRequest | PiJournalRequest): Promise<unknown>;
  waitUntilConnected(ms: number): Promise<unknown>;
};

const runner = () => (mainContext()?.state.stellaHostRunner as Runner | null | undefined) ?? null;
const services = () => mainContext()?.services ?? {};

const runHere = async (request: PiChatRequest | PiJournalRequest) => {
  const current = runner();
  if (!current) throw new Error("Stella runtime not available");
  await current.waitUntilConnected(request.op === "submit" || request.op === "journal.turn" || request.op === "journal.head" ? 30_000 : 5_000);
  return await current.piChat(request);
};

let store: PeerStore | null = null;
let chats: ComputerLink | null = null;
const pairedListeners = new Set<(device: P2pDevice) => void>();

const readJson = (path: string): Record<string, string> => {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
};

const readLocalChunk = async (path: string, offset: number, length: number) => {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const chunk = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
    return { data: chunk.subarray(0, bytesRead).toString("base64"), size };
  } finally {
    await file.close();
  }
};

/** Local copies of files on paired computers, by computer and path. */
const copies = new Map<string, Promise<string | null>>();

const localCopy = (link: ComputerLink, conversationId: string, path: string): Promise<string | null> => {
  const target = link.resolve(conversationId);
  if (!target) return Promise.resolve(null);
  const key = `${target.computer.id}\0${path}`;
  const known = copies.get(key);
  if (known) return known;
  if (!link.online(target.computer.id)) return Promise.resolve(null);
  const work = (async () => {
    const dir = join(p2pDataDir(), "cache", peerTag(target.computer.id));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const name = `${createHash("sha256").update(path).digest("hex").slice(0, 12)}-${basename(path).replace(/[^\w.-]+/g, "_").slice(-80)}`;
    const copy = join(dir, name);
    if (await stat(copy).then((s) => s.isFile(), () => false)) return copy;
    const partial = `${copy}.part`;
    const file = await open(partial, "w", 0o600);
    try {
      await link.download(conversationId, path, async (offset, data) => {
        const bytes = Buffer.from(data, "base64");
        await file.write(bytes, 0, bytes.length, offset);
      });
    } finally {
      await file.close();
    }
    await rename(partial, copy);
    return copy;
  })().catch(() => {
    copies.delete(key);
    return null;
  });
  copies.set(key, work);
  return work;
};

/** Starts the link: this computer serves the devices paired to it and reaches the computers it paired to. */
export function startP2p(api: ElectronApi): void {
  if (store) return;
  const transport = engineTransport;
  store = createPeerStore(transport);
  const chatsFile = join(p2pDataDir(), "chats.json");
  chats = createComputerLink(transport, store, {
    remembered: {
      load: () => readJson(chatsFile),
      save(saved) {
        try {
          mkdirSync(p2pDataDir(), { recursive: true, mode: 0o700 });
          writeFileSync(chatsFile, JSON.stringify(saved, null, 2), { mode: 0o600 });
        } catch {}
      },
    },
    readFile: readLocalChunk,
  });

  serveDevices(transport, {
    name: computerName,
    platform: process.platform,
    piChat: runHere,
    onPiChatEvents: (listener) => api.piChat.onEvents(listener as (payload: PiChatEventsPayload) => void),
    onRuntimeReady: (listener) => {
      let ready = true;
      return api.agent.onAvailability((snapshot) => {
        const now = Boolean(snapshot.connected && snapshot.ready);
        if (now && !ready) listener();
        ready = now;
      });
    },
    conversationId: async () => {
      const history = services().localChatHistoryService as { getOrCreateDefaultConversationId(): string | Promise<string> } | undefined;
      return history ? await history.getOrCreateDefaultConversationId() : null;
    },
    signedIn: async () => {
      const auth = services().authService as { getAuthToken(): Promise<string | null> } | undefined;
      return Boolean(await auth?.getAuthToken().catch(() => null));
    },
    inboxDir: join(p2pDataDir(), "inbox"),
  });

  transport.on((event) => {
    if (event.kind === "device" && event.state === "paired" && event.device) {
      const device = { ...event.device, connected: false };
      for (const listener of pairedListeners) listener(device);
    }
  });

  void startLink()
    .then(() => store!.refresh())
    .then(() => {
      for (const computer of store!.get().computers) void transport.command("computer.connect", { id: computer.id }).catch(() => undefined);
    })
    .catch((error: unknown) => console.error("[p2p] the device link didn't start:", error));
}

const waitFor = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<null>((done) => setTimeout(() => done(null), ms))]);

const NO_PEERS: P2pPeers = { devices: [], computers: [] };

export function p2pApi(): P2pApi {
  const live = () => {
    if (!store || !chats) throw new Error("The device link isn't running.");
    return { store, chats };
  };
  return {
    status: () => engineTransport.command<P2pStatus>("status"),
    peers: () => store?.get() ?? NO_PEERS,
    subscribe: (listener) => store?.subscribe(listener) ?? (() => {}),
    createPairing: () => engineTransport.command<P2pPairing>("pairing.create"),
    cancelPairing: () => engineTransport.command<void>("pairing.cancel"),
    onPaired(listener) {
      pairedListeners.add(listener);
      return () => pairedListeners.delete(listener);
    },
    revokeDevice: async (id) => {
      await engineTransport.command("device.revoke", { id });
      await store?.refresh();
    },
    async pair(code) {
      const { store, chats } = live();
      const paired = await engineTransport.command<{ id: string }>("pair", { code: code.trim() });
      await store.refresh();
      await waitFor(chats.untilOnline(paired.id), 15_000);
      const computer = store.get().computers.find((c) => c.id === paired.id);
      if (!computer) throw new Error("Pairing didn't finish.");
      const hello = await chats.hello(computer).catch(() => null);
      return { computer, conversationId: hello?.conversationId ? chats.conversationFor(computer.id) : null };
    },
    async forgetComputer(id) {
      const { store, chats } = live();
      await engineTransport.command("computer.forget", { id });
      await chats.forget(id);
      await store.refresh();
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
    conversations: {
      owns: (conversationId) => chats?.owns(conversationId) ?? false,
      channel: (conversationId) => live().chats.channel(conversationId),
      startTurn: (conversationId, turn) => live().chats.startTurn(conversationId, turn),
      localCopy: (conversationId, path) => (chats ? localCopy(chats, conversationId, path) : Promise.resolve(null)),
      away: (conversationId) => chats?.away(conversationId) ?? false,
    },
    retry(computerId) {
      void engineTransport.command("computer.retry", computerId ? { id: computerId } : {}).catch(() => undefined);
    },
  };
}
