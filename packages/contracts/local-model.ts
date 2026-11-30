/**
 * Models served by a model server on this computer (Ollama, LM Studio, llama.cpp, Jan, vLLM…),
 * spoken to over the OpenAI-compatible chat completions API.
 */

export const LOCAL_MODEL_PROVIDER_ID = "local";
export const DEFAULT_LOCAL_MODEL_BASE_URL = "http://127.0.0.1:11434/v1";

/** Marks a failed local-model turn, so the chat can say what is wrong and how to fix it. */
export const LOCAL_MODEL_UNREACHABLE_MARK = "[local-model/unreachable]";
export const LOCAL_MODEL_MISSING_MARK = "[local-model/missing]";

export type LocalModelServer = { name: string; baseUrl: string };

/** The servers Stella looks for, at each app's default address. */
export const LOCAL_MODEL_SERVERS: readonly LocalModelServer[] = [
  { name: "Ollama", baseUrl: DEFAULT_LOCAL_MODEL_BASE_URL },
  { name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1" },
  { name: "Jan", baseUrl: "http://127.0.0.1:1337/v1" },
  { name: "llama.cpp", baseUrl: "http://127.0.0.1:8080/v1" },
  { name: "vLLM", baseUrl: "http://127.0.0.1:8000/v1" },
];

const normalizedBaseUrl = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/, "");

export const localModelServerName = (baseUrl: string): string | null =>
  LOCAL_MODEL_SERVERS.find((server) => normalizedBaseUrl(server.baseUrl) === normalizedBaseUrl(baseUrl))?.name ?? null;

/** `host:port` of a server's base URL, the way people type it into their model app. */
export const localModelServerAddress = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).host || baseUrl;
  } catch {
    return baseUrl;
  }
};

/**
 * The model id Stella stores for a model on a local server: the bare name on Ollama's default address,
 * `<encoded base URL>/<name>` anywhere else.
 */
export const localModelId = (baseUrl: string, model: string): string =>
  normalizedBaseUrl(baseUrl) === normalizedBaseUrl(DEFAULT_LOCAL_MODEL_BASE_URL)
    ? model
    : `${encodeURIComponent(normalizedBaseUrl(baseUrl))}/${model}`;

const UNREACHABLE_PATTERN =
  /econnrefused|connection refused|unable to connect|connection error|fetch failed|failed to fetch|enotfound|ehostunreach|enetunreach|eaddrnotavail|socket hang up/i;
const MISSING_PATTERN = /model[^\n]{0,120}?(?:not found|does not exist|not loaded|no such)|model_not_found|not_found_error|no models? (?:are )?loaded/i;

/**
 * Turns a local server's raw failure into a message that names the server and says what to do,
 * or null when the failure is something else (it is kept as it was).
 */
export const describeLocalModelFailure = (
  raw: string | undefined,
  target: { baseUrl: string; model: string },
): string | null => {
  const text = raw?.trim() ?? "";
  if (!text || text.startsWith(LOCAL_MODEL_UNREACHABLE_MARK) || text.startsWith(LOCAL_MODEL_MISSING_MARK)) return null;
  const address = localModelServerAddress(target.baseUrl);
  const server = localModelServerName(target.baseUrl);
  if (UNREACHABLE_PATTERN.test(text)) {
    const app = server ?? "the app that runs your model";
    return `${LOCAL_MODEL_UNREACHABLE_MARK} Nothing is answering at ${address}, where Stella expects your local model server. Open ${app} and send again, or pick another model in Models.`;
  }
  if (/\b404\b/.test(text) || MISSING_PATTERN.test(text)) {
    const fix =
      server === "Ollama"
        ? `Download it with \`ollama pull ${target.model}\``
        : server === "LM Studio"
          ? "Download and load it in LM Studio"
          : "Download or load it in your model app";
    return `${LOCAL_MODEL_MISSING_MARK} Your local model server at ${address} doesn't have the model “${target.model}”. ${fix}, or pick one of your installed models in Models.`;
  }
  return null;
};

/** A name in a server's model list that is an embedding model, which can't chat. */
export const isLocalEmbeddingModel = (name: string): boolean => /embed/i.test(name);
