// The device link in the windowed app: this computer serves the devices paired to it, reaches the
// computers it paired to, and the UI gets both through `stella.host.p2p`. The link stays off at
// launch until there is something to serve or reach (a paired peer, a pairing the person starts, or
// local-network discovery turned on in Settings), so a plain launch never touches the network.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, open, rename, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PiChatEventsPayload, PiChatRequest, PiJournalRequest } from "@stella/contracts/pi-chat";
import { parseRemoteConversationId, peerTag, type P2pApi, type P2pDevice, type P2pPairing, type P2pPairResult, type P2pPeers, type P2pShortCode, type P2pStatus } from "@stella/contracts/p2p";
import { createComputerLink, createPeerStore, type ComputerLink, type PeerStore } from "@stella/contracts/p2p-device";
import { mainContext } from "../main-context";
import type { ElectronApi } from "../renderer-api";
import { serveDevices } from "./computer";
import { addLocalOwnerRoute, localDriveFile, localOwnerApi, localOwnerBaseUrl } from "../local-owner";
import { linkDrive } from "./link-drive";
import { computerName, engineTransport, hasPairedPeers, linkStarted, localNetworkSetting, p2pDataDir, saveLocalNetworkSetting, startLink } from "./link";
import { createConfirmStore, createNearbyStore } from "./nearby";

type Runner = {
  piChat(request: PiChatRequest | PiJournalRequest): Promise<unknown>;
  waitUntilConnected(ms: number): Promise<unknown>;
};

type RunnerBindings = { onRunnerChanged(listener: (runner: Runner | null) => void): () => void };

const runner = () => (mainContext()?.state.stellaHostRunner as Runner | null | undefined) ?? null;
const services = () => mainContext()?.services ?? {};

/** The runner, waiting for startup to create it: a paired device's request can arrive first. */
const runnerWithin = async (timeoutMs: number): Promise<Runner> => {
  const current = runner();
  if (current) return current;
  const bindings = (mainContext() as { lifecycle?: RunnerBindings } | null)?.lifecycle;
  if (!bindings) throw new Error("Stella runtime not available");
  return await new Promise<Runner>((resolve, reject) => {
    const off = bindings.onRunnerChanged((next) => {
      if (!next) return;
      clearTimeout(timer);
      off();
      resolve(next);
    });
    const timer = setTimeout(() => {
      off();
      reject(new Error("Stella runtime not available"));
    }, timeoutMs);
  });
};

const runHere = async (request: PiChatRequest | PiJournalRequest) => {
  const timeoutMs = request.op === "submit" || request.op === "journal.turn" || request.op === "journal.head" ? 30_000 : 5_000;
  const started = Date.now();
  const current = await runnerWithin(timeoutMs);
  await current.waitUntilConnected(Math.max(1, timeoutMs - (Date.now() - started)));
  return await current.piChat(request);
};

let store: PeerStore | null = null;
let chats: ComputerLink | null = null;
let nearby: ReturnType<typeof createNearbyStore> | null = null;
let confirms: ReturnType<typeof createConfirmStore> | null = null;
const pairedListeners = new Set<(device: P2pDevice) => void>();
const shortEndedListeners = new Set<(reason: string) => void>();
const nearbyEndedListeners = new Set<(id: string, reason: string) => void>();
const localListeners = new Set<() => void>();
let localNetwork = false;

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
  const drives = linkDrive(localOwnerBaseUrl, (computerId, path, offset, length) => chats!.readDrive(computerId, path, offset, length));
  addLocalOwnerRoute(drives.handle);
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
    driveUrl: drives.url,
  });
  nearby = createNearbyStore(transport);
  confirms = createConfirmStore(transport);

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
    owner: { ...localOwnerApi(), driveFile: localDriveFile },
  });

  transport.on((event) => {
    if (event.kind === "device" && event.state === "paired" && event.device) {
      const device = { ...event.device, connected: false };
      for (const listener of pairedListeners) listener(device);
    } else if (event.kind === "pairing" && event.state === "short_ended") {
      for (const listener of shortEndedListeners) listener(event.reason);
    } else if (event.kind === "nearby" && event.state === "ended" && event.reason !== "paired") {
      for (const listener of nearbyEndedListeners) listener(event.id, event.reason);
    }
  });

  localNetwork = localNetworkSetting();
  if (localNetwork || hasPairedPeers()) {
    void startLink()
      .then(() => store!.refresh())
      .then(() => {
        for (const computer of store!.get().computers) void transport.command("computer.connect", { id: computer.id }).catch(() => undefined);
      })
      .catch((error: unknown) => console.error("[p2p] the device link didn't start:", error));
  }
}

const waitFor = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<null>((done) => setTimeout(() => done(null), ms))]);

const NO_PEERS: P2pPeers = { devices: [], computers: [] };

const listen = <A extends unknown[]>(set: Set<(...args: A) => void>, listener: (...args: A) => void) => {
  set.add(listener);
  return () => void set.delete(listener);
};

/** The person typed a short code (`K7M-Q2X-49P`, any case, dashes optional) rather than a full one. */
const isShortCode = (code: string) => /^[0-9a-z]{9}$/i.test(code.trim().replace(/[\s-]/g, ""));

export function p2pApi(): P2pApi {
  const live = () => {
    if (!store || !chats) throw new Error("The device link isn't running.");
    return { store, chats };
  };
  const finishPairing = async (id: string): Promise<P2pPairResult> => {
    const { store, chats } = live();
    await store.refresh();
    await waitFor(chats.untilOnline(id), 15_000);
    const computer = store.get().computers.find((c) => c.id === id);
    if (!computer) throw new Error("Pairing didn't finish.");
    const hello = await chats.hello(computer).catch(() => null);
    return { computer, conversationId: hello?.conversationId ? chats.conversationFor(computer.id) : null };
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
    createShortCode: () => engineTransport.command<P2pShortCode>("pairing.short"),
    onShortCodeEnded: (listener) => listen(shortEndedListeners, listener),
    async pair(code) {
      const short = isShortCode(code);
      const paired = await engineTransport.command<{ id: string }>(short ? "pair.short" : "pair", { code: code.trim() });
      return await finishPairing(paired.id);
    },
    localNetwork: () => localNetwork,
    subscribeLocalNetwork: (listener) => listen(localListeners, listener),
    async setLocalNetwork(on) {
      if (on === localNetwork) return;
      saveLocalNetworkSetting(on);
      localNetwork = on;
      for (const listener of localListeners) listener();
      // Turning it on starts the link if it wasn't running (it reads the setting); off only has
      // something to stop when the link runs.
      if (on || linkStarted()) await engineTransport.command("local.set", { on }).catch((error: unknown) => console.error("[p2p] local network:", error));
    },
    nearby: () => nearby?.get() ?? [],
    watchNearby: (listener) => nearby?.watch(listener) ?? (() => {}),
    askNearby: async (id) => {
      await engineTransport.command("pair.nearby", { id });
    },
    async confirmNearby(id, digits) {
      const paired = await engineTransport.command<{ id: string }>("pair.nearby.confirm", { id, code: digits });
      return await finishPairing(paired.id);
    },
    cancelNearby(id) {
      void engineTransport.command("pair.nearby.cancel", { id }).catch(() => undefined);
    },
    onNearbyEnded: (listener) => listen(nearbyEndedListeners, listener),
    confirming: () => confirms?.get() ?? null,
    subscribeConfirming: (listener) => confirms?.subscribe(listener) ?? (() => {}),
    allowNearby: async (request) => {
      await engineTransport.command("pairing.allow", { request });
    },
    denyNearby: async (request) => {
      await engineTransport.command("pairing.deny", { request });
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
      owner: (conversationId) => chats?.ownerFor(conversationId) ?? null,
      away: (conversationId) => chats?.away(conversationId) ?? false,
    },
    retry(computerId) {
      void engineTransport.command("computer.retry", computerId ? { id: computerId } : {}).catch(() => undefined);
    },
  };
}
