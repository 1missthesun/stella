import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";

const BUNDLED_PROVIDERS = [
  "anthropic",
  "cerebras",
  "github-copilot",
  "google",
  "huggingface",
  "kimi-coding",
  "meta",
  "minimax",
  "minimax-cn",
  "openai",
  "opencode",
  "opencode-go",
  "openrouter",
  "vercel-ai-gateway",
  "xai",
  "xiaomi",
  "xiaomi-token-plan-ams",
  "xiaomi-token-plan-cn",
  "xiaomi-token-plan-sgp",
  "zai",
] as const;

const CHATGPT_PROVIDER = "chatgpt";

type ProviderCatalogGroups = Record<string, Record<string, Model<Api> & { type?: string }>>;

const resolveProviderDataDir = (): string => {
  const g = globalThis as {
    __stellaAppPath?: (relative: string) => string;
    __stellaRuntimeBytecode?: { chunksDir?: string };
    Bun?: { resolveSync?: (specifier: string, parent: string) => string };
  };
  if (g.__stellaRuntimeBytecode?.chunksDir) {
    const chunkDataDir = path.join(
      g.__stellaRuntimeBytecode.chunksDir,
      "provider-data",
    );
    if (fs.existsSync(chunkDataDir)) return chunkDataDir;
  }
  const baseDir = g.__stellaAppPath
    ? g.__stellaAppPath("packages/runtime")
    : path.resolve(import.meta.dirname, "..");
  if (typeof g.Bun?.resolveSync === "function") {
    return path.join(
      path.dirname(g.Bun.resolveSync("@earendil-works/pi-ai/models", baseDir)),
      "providers",
      "data",
    );
  }
  const req = createRequire(path.join(baseDir, "package.json"));
  return path.join(
    path.dirname(req.resolve("@earendil-works/pi-ai/models")),
    "providers",
    "data",
  );
};

const readProviderChatModels = (dataDir: string, providerId: string): Model<Api>[] => {
  const groups = JSON.parse(
    fs.readFileSync(path.join(dataDir, `${providerId}.json`), "utf8"),
  ) as ProviderCatalogGroups;
  const byId = new Map<string, Model<Api>>();
  for (const models of Object.values(groups)) {
    for (const model of Object.values(models)) {
      if (model.type === "chat") {
        byId.set(model.id, model);
      }
    }
  }
  return [...byId.values()];
};

export const bundledModels = (): Map<string, Model<Api>[]> => {
  const dataDir = resolveProviderDataDir();
  const bundled = new Map<string, Model<Api>[]>();
  for (const providerId of BUNDLED_PROVIDERS) {
    bundled.set(providerId, readProviderChatModels(dataDir, providerId));
  }
  bundled.set(
    CHATGPT_PROVIDER,
    readProviderChatModels(dataDir, "openai-codex").map((model) => ({
      ...model,
      provider: CHATGPT_PROVIDER,
      api: "chatgpt-responses" as Api,
      baseUrl: "https://api.openai.com/v1",
    })),
  );
  return bundled;
};
