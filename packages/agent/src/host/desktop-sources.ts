import { steadyNow } from "@stella/contracts/server-clock";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createExecutionContextSnapshot,
  type ExecutionContextSnapshot,
  type ExecutionDestination,
  type MediaAccess,
} from "@stella/contracts/execution-context";
import { STELLA_PROMPTS_PATH } from "@stella/contracts/stella-api";
import { boardContextBlock, type ActivitySnapshot } from "@stella/contracts/backend/activity";
import { BackendClient } from "@stella/contracts/backend/client";
import { readOrSeedPersonality } from "@stella/runtime/kernel/personality/personality";
import { resolveRuntimeSourceAsset } from "@stella/runtime/kernel/shared/runtime-paths";
import { renderSkillCatalogBlock } from "@stella/runtime/kernel/shared/skill-catalog";
import type { StellaAgentPromptId, StellaContextSources, StellaMemory } from "../stella/context.ts";

const BUNDLED_PROMPTS = (() => {
  const fromRelative = fileURLToPath(new URL("../../../runtime/extensions/stella-runtime/", import.meta.url));
  if (existsSync(fromRelative)) return fromRelative;
  return resolveRuntimeSourceAsset("extensions", "stella-runtime");
})();

const bundledPath = (id: StellaAgentPromptId): string =>
  path.join(BUNDLED_PROMPTS, "agent-metadata", id.replace(/^agents\//, ""));

const OPTIONAL_FILE_CACHE_MAX = 64;
const optionalFileCache = new Map<
  string,
  { mtimeMs: number; ctimeMs: number; size: number; ino: number; text: string | undefined }
>();

const readOptional = async (file: string): Promise<string | undefined> => {
  try {
    const s = await stat(file);
    const cached = optionalFileCache.get(file);
    if (
      cached &&
      cached.mtimeMs === s.mtimeMs &&
      cached.ctimeMs === s.ctimeMs &&
      cached.size === s.size &&
      cached.ino === s.ino
    ) {
      return cached.text;
    }
    const raw = await readFile(file, "utf8");
    const text = raw.trim() === "" ? undefined : raw;
    optionalFileCache.delete(file);
    optionalFileCache.set(file, {
      mtimeMs: s.mtimeMs,
      ctimeMs: s.ctimeMs,
      size: s.size,
      ino: s.ino,
      text,
    });
    while (optionalFileCache.size > OPTIONAL_FILE_CACHE_MAX) {
      const oldest = optionalFileCache.keys().next().value;
      if (oldest === undefined) break;
      optionalFileCache.delete(oldest);
    }
    return text;
  } catch {
    optionalFileCache.delete(file);
    return undefined;
  }
};

type ServedPrompts = { revision: string; prompts: Map<string, string>; checkedAt: number };

const SERVED_PROMPTS_MAX_AGE_MS = 5 * 60_000;

function servedPrompts(backendUrl: string | undefined) {
  let current: ServedPrompts | undefined;
  let pending: Promise<void> | undefined;
  const refresh = async () => {
    if (!backendUrl) return;
    try {
      const response = await fetch(`${backendUrl.replace(/\/+$/, "")}${STELLA_PROMPTS_PATH}`, {
        headers: current ? { "if-none-match": `"${current.revision}"` } : {},
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 304 && current) {
        current = { ...current, checkedAt: steadyNow() };
        return;
      }
      if (!response.ok) return;
      const body = (await response.json()) as { revision: string; prompts: { id: string; content: string }[] };
      current = {
        revision: body.revision,
        prompts: new Map(body.prompts.map((prompt) => [prompt.id, prompt.content])),
        checkedAt: steadyNow(),
      };
    } catch {}
  };
  const start = () => (pending ??= refresh().finally(() => (pending = undefined)));
  return async (id: string): Promise<string | undefined> => {
    if (current === undefined) await start();
    else if (steadyNow() - current.checkedAt > SERVED_PROMPTS_MAX_AGE_MS) void start();
    return current?.prompts.get(id);
  };
}

const BOARD_FIRST_READ_MS = 1_500;

let boardClient: { baseUrl: string; client: BackendClient } | undefined;
const boardWatches = new Map<string, { latest?: ActivitySnapshot; first: Promise<void> }>();

/**
 * The orchestrator's board for one cloud-stored conversation, as its context shows it. The board is
 * watched live (one socket for every conversation), so a turn reads the newest without a request.
 */
export function desktopBoardSource(
  auth: () => { baseUrl: string; authToken: string } | null,
  conversationId: string,
): () => Promise<string | undefined> {
  return async () => {
    const current = auth();
    if (!current) return undefined;
    if (boardClient?.baseUrl !== current.baseUrl) {
      boardClient?.client.dispose();
      boardWatches.clear();
      boardClient = {
        baseUrl: current.baseUrl,
        client: new BackendClient({ baseUrl: current.baseUrl, getToken: async () => auth()?.authToken ?? null }),
      };
    }
    let watch = boardWatches.get(conversationId);
    if (!watch) {
      let settle: () => void = () => {};
      const entry: { latest?: ActivitySnapshot; first: Promise<void> } = { first: new Promise((resolve) => (settle = resolve)) };
      boardClient.client.watch(
        "activity.get",
        { conversationId },
        (value) => {
          entry.latest = value;
          settle();
        },
        () => settle(),
      );
      boardWatches.set(conversationId, entry);
      watch = entry;
    }
    if (!watch.latest) await Promise.race([watch.first, new Promise((resolve) => setTimeout(resolve, BOARD_FIRST_READ_MS))]);
    return watch.latest ? boardContextBlock(watch.latest, Date.now()) : undefined;
  };
}

export type DesktopSourcesOptions = {
  stellaHome: string;
  backendUrl?: string;
  memoryEnabled?: () => boolean;
  destination: ExecutionDestination;
  media?: () => MediaAccess | undefined;
  locale?: () => Promise<string | undefined>;
  cloudStored?: boolean;
  executionContext?: () => Promise<ExecutionContextSnapshot | undefined>;
  board?: () => Promise<string | undefined>;
  signedIn?: () => boolean;
};

export function desktopContextSources(options: DesktopSourcesOptions): StellaContextSources {
  const served = servedPrompts(options.backendUrl);
  return {
    env: "desktop",
    homeFolders: { home: os.homedir(), stellaHome: path.resolve(options.stellaHome) },
    agentPrompt: async (id) => (await served(id)) ?? (await readOptional(bundledPath(id))),
    personality: async () => readOrSeedPersonality(options.stellaHome) || undefined,
    memory: async (): Promise<StellaMemory> => {
      if (options.memoryEnabled?.() === false) return { enabled: false };
      const [main, rules] = await Promise.all([
        readOptional(path.join(options.stellaHome, "memories", "main.md")),
        readOptional(path.join(options.stellaHome, "memories", "rules.md")),
      ]);
      return { enabled: true, ...(main ? { main } : {}), ...(rules ? { rules } : {}) };
    },
    rules: async () =>
      options.memoryEnabled?.() === false
        ? undefined
        : await readOptional(path.join(options.stellaHome, "memories", "rules.md")),
    skillsCatalog: async () => renderSkillCatalogBlock(options.stellaHome),
    executionContext: async () => {
      const loaded = await options.executionContext?.();
      return createExecutionContextSnapshot({
        devices: loaded?.devicesKnown ? loaded.devices : null,
        destination: options.destination,
        media: loaded?.media ?? options.media?.(),
        emotes: loaded?.emotes,
      });
    },
    locale: async () => options.locale?.(),
    ...(options.signedIn ? { account: async () => (options.signedIn!() ? "signed_in" : "signed_out") } : {}),
    codeHistory: async (agentType) => agentType !== "orchestrator" || options.cloudStored === true,
    ...(options.board ? { board: options.board } : {}),
  };
}
