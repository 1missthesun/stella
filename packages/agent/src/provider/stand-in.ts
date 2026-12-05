import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
  getSystemMessageText,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type FauxContentBlock,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { createModels, createProvider, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import {
  isStandInActive,
  parseStandInScript,
  STAND_IN_LOG_PREFIX,
  STAND_IN_SCRIPT_ENV,
  STAND_IN_SCRIPT_PARTS,
  standInAnswer,
  type StandInScript,
} from "@stella/contracts/stand-in";
import type { StellaGatewayAccess, StellaModelSpec } from "./stella.ts";

// A draft copy's stand-in AI (contracts/stand-in.ts) for Stella's own harness: every model a stand-in copy's harness
// calls (Stella's models, account and direct keys, ChatGPT) answers from the script through pi-ai's faux provider, so
// replies, tool calls and usage run as they would on a real model, and nothing goes to a gateway or provider.

export const standInActive = (): boolean => isStandInActive(process.env);

export const standInScriptPath = (): string =>
  process.env[STAND_IN_SCRIPT_ENV]?.trim() ||
  path.join(process.env.STELLA_DATA_DIR?.trim() || path.join(os.homedir(), ".stella"), ...STAND_IN_SCRIPT_PARTS);

let unreadable: string | undefined;
/** The script as it is now (read on every model call), or null: no file, or one that isn't a script. */
export const readStandInScript = (): StandInScript | null => {
  const file = standInScriptPath();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const script = parseStandInScript(text);
  if (!script && unreadable !== text) {
    unreadable = text;
    console.warn(`${STAND_IN_LOG_PREFIX} ${file} isn't a script (JSON with "rules"); answering with the fallback line.`);
  }
  return script;
};

const textOf = (content: Message["content"]): string =>
  typeof content === "string"
    ? content
    : content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");

export type StandInTurn = { trigger: string; stepIndex: number; result: string; system: string };

/** What a model call answers: the latest incoming (user) message, the answers since it, its latest tool result. */
export const standInTurn = (messages: readonly Message[], systemPrompt?: string): StandInTurn => {
  let at = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.role === "user") {
      at = index;
      break;
    }
  }
  const after = messages.slice(at + 1);
  const results = after.filter((message) => message.role === "toolResult");
  const system = [
    systemPrompt ?? "",
    ...messages.flatMap((message) => (message.role === "system" ? [getSystemMessageText(message)] : [])),
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    trigger: at >= 0 ? textOf(messages[at]!.content) : "",
    stepIndex: after.filter((message) => message.role === "assistant").length,
    result: results.length ? textOf(results.at(-1)!.content) : "",
    system,
  };
};

/** A background call (a title, a summary) that no rule matches: a plain line, not the script's fallback. */
const BACKGROUND_TEXT = "Stand-in reply.";

export type StandInReply = {
  content: FauxContentBlock[];
  stopReason: "stop" | "toolUse";
  rule: number | null;
};

/** The script's answer to a model call, logged as one STAND_IN_LOG_PREFIX line. */
export const standInReply = (args: { engine: string; turn: StandInTurn; background?: boolean; model?: string }): StandInReply => {
  const { turn } = args;
  const answer = standInAnswer({
    script: readStandInScript(),
    trigger: turn.trigger,
    system: turn.system,
    stepIndex: turn.stepIndex,
    result: turn.result,
  });
  const step = args.background && answer.rule === null ? { text: BACKGROUND_TEXT } : answer.step;
  const tools = step.tools ?? [];
  const content: FauxContentBlock[] = [
    ...(step.thinking ? [fauxThinking(step.thinking)] : []),
    ...(step.text || !tools.length ? [fauxText(step.text ?? "")] : []),
    // The script is JSON, so its args are too.
    ...tools.map((tool) => fauxToolCall(tool.name, (tool.args ?? {}) as Parameters<typeof fauxToolCall>[1])),
  ];
  console.info(
    `${STAND_IN_LOG_PREFIX} engine=${args.engine} rule=${answer.rule ?? "fallback"} step=${turn.stepIndex} tools=${tools.map((tool) => tool.name).join(",") || "-"}` +
      `${args.background ? " kind=background" : ""}${args.model ? ` model=${args.model}` : ""} trigger=${JSON.stringify(turn.trigger.replace(/\s+/g, " ").slice(0, 80))}`,
  );
  return { content, stopReason: tools.length ? "toolUse" : "stop", rule: answer.rule };
};

type FauxCore = ReturnType<typeof createFauxCore>;
const cores = new Map<string, FauxCore>();
/** One faux core per API and provider, so a reply carries the model's own api and provider, as a real one does. */
const coreFor = (model: Model<Api>): FauxCore => {
  const key = `${model.api}\u0000${model.provider}`;
  let core = cores.get(key);
  if (!core) {
    core = createFauxCore({ api: model.api, provider: model.provider, models: [{ id: model.id }] });
    cores.set(key, core);
  }
  return core;
};

/**
 * A stream that answers from the script. Usage is the faux provider's estimate (tokens from the prompt and reply,
 * cache reads and writes per session, zero cost), so usage accounting runs as on a real model.
 */
export const standInStream =
  (engine: string, options: { background?: boolean } = {}) =>
  (model: Model<Api>, context: TranscriptContext, streamOptions?: SimpleStreamOptions): AssistantMessageEventStream => {
    const core = coreFor(model);
    core.appendResponses([
      (asked): AssistantMessage => {
        const reply = standInReply({
          engine,
          turn: standInTurn(asked.messages),
          model: `${model.provider}/${model.id}`,
          ...(options.background ? { background: true } : {}),
        });
        return fauxAssistantMessage(reply.content, { stopReason: reply.stopReason });
      },
    ]);
    // The faux core takes the response just queued, synchronously; a deferred request is answered at once.
    const { deferred: _deferred, ...sent } = (streamOptions ?? {}) as SimpleStreamOptions & { deferred?: unknown };
    return core.stream(model, context, sent);
  };

const STAND_IN_AUTH: Provider["auth"] = {
  apiKey: { name: "Stand-in AI", resolve: async () => ({ auth: { apiKey: "stand-in" }, source: "stand-in" }) },
};

/** The provider, answering from the script: no key or login needed, no catalog refresh, no images or classifiers. */
export const standInProvider = (provider: Provider, engine = "stella"): Provider => {
  const stream = standInStream(engine);
  const {
    refreshModels: _refresh,
    fetchDeferred: _fetchDeferred,
    cancelDeferred: _cancelDeferred,
    generateImages: _images,
    classify: _classify,
    ...kept
  } = provider;
  return { ...kept, auth: STAND_IN_AUTH, stream: stream as Provider["stream"], streamSimple: stream };
};

/** In a stand-in copy: every provider set on these models answers from the script, except `kept` ones (the CLI
 * engines, whose own stand-ins run their real CLIs). Elsewhere the models are returned untouched. */
export const standInModels = <M extends MutableModels>(models: M, kept: readonly string[] = []): M => {
  if (!standInActive()) return models;
  const setProvider = models.setProvider.bind(models);
  models.setProvider = (provider) => setProvider(kept.includes(provider.id) ? provider : standInProvider(provider));
  return models;
};

/** Stella's models in a stand-in copy: no catalog, gateway or capability; the provider answers from the script. */
export const STAND_IN_GATEWAY_ORIGIN = "http://stand-in.invalid";
export const standInGatewayAccess = (): StellaGatewayAccess => ({
  relayBaseUrl: `${STAND_IN_GATEWAY_ORIGIN}/v1/relay`,
  capability: async () => "stand-in",
  fetch: async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    console.error(`${STAND_IN_LOG_PREFIX} refused a gateway call in a stand-in copy: ${url}`);
    throw new Error(`A stand-in copy calls no gateway (${url}).`);
  },
});

export const standInStellaSpecs = (alias: string, agentTypes: readonly string[]): StellaModelSpec[] =>
  agentTypes.map((agentType) => ({
    agentType,
    alias,
    protocol: "openai-completions",
    name: `Stand-in (${alias})`,
    reasoning: true,
    supportsImages: true,
  }));
/**
 * A one-shot completion (a title, a summary, a View's AI call) in a stand-in copy: answered from the script as a
 * background call (a plain line unless a rule matches), streamed through the same faux provider as turns.
 */
export const standInCompletion = async (args: {
  label: string;
  systemPrompt?: string;
  userText: string;
  onDelta?: (delta: string) => void;
}): Promise<AssistantMessage> => {
  const model = {
    id: args.label,
    name: "Stand-in",
    api: "openai-completions",
    provider: "stand-in",
    baseUrl: STAND_IN_GATEWAY_ORIGIN,
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
  } satisfies Model<Api>;
  const stream = standInStream("one-shot", { background: true });
  const models = createModels();
  models.setProvider(
    createProvider({ id: model.provider, auth: STAND_IN_AUTH, models: [model], api: { [model.api]: { stream, streamSimple: stream } } }),
  );
  const reply = models.streamSimple(model, {
    ...(args.systemPrompt ? { systemPrompt: args.systemPrompt } : {}),
    messages: [{ role: "user", content: [{ type: "text", text: args.userText }], timestamp: Date.now() }],
  });
  for await (const event of reply) {
    if (event.type === "text_delta" && event.delta) args.onDelta?.(event.delta);
  }
  return await reply.result();
};