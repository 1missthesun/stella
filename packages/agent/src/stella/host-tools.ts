import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { withAbortSignal, withoutAbortSignal } from "@earendil-works/chord/context";
import type { ImageContent, Message, SystemMessage, TextContent } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import path from "node:path";
import {
  AgentDoc,
  defineExtension,
  GenerationTask,
  hook,
  type Extension,
  type ToolRegistration,
  type Wrap,
  wrapTool,
} from "@earendil-works/pi-durable";
import { codeAllToolsFor } from "@stella/contracts/code-nested-tools";
import {
  needsProviderToolSchemaNormalization,
  normalizeProviderToolInputSchema,
} from "@stella/runtime/kernel/tools/provider-tool-schema";
import { getToolArgumentPreparer } from "@stella/runtime/kernel/tools/argument-preparers";
import { toolCallHoldDetails, type ToolCallHold } from "@stella/contracts/long-tool-call";
import { watchToolCallAbandonment } from "../engine/abandoned-calls.ts";
import { StellaAgentDoc } from "./agent-doc.ts";
import { ANTIGRAVITY_CLI_PROVIDER_ID, CLAUDE_CODE_PROVIDER_ID } from "../engine/selection.ts";
import { CHATGPT_PROVIDER_ID } from "../provider/chatgpt.ts";
import { STELLA_PROVIDER_ID } from "../provider/stella.ts";
import { CLAUDE_CODE_TASK_TOOLS, claudeTaskStepOps } from "@stella/runtime/kernel/integrations/claude-code-native-tools";

const WITHHELD_BY_PROVIDER: Readonly<Record<string, readonly string[]>> = {
  [CLAUDE_CODE_PROVIDER_ID]: ["web"],
  [ANTIGRAVITY_CLI_PROVIDER_ID]: ["web"],
  [CHATGPT_PROVIDER_ID]: ["web"],
};

/** Tools that only mean something while the conversation runs on Stella's own models. */
const STELLA_MODEL_ONLY_TOOLS: ReadonlySet<string> = new Set(["connect_plan"]);

export const STELLA_ORCHESTRATOR_TOOLS = "stella-tools-orchestrator";
export const STELLA_AGENT_TOOLS = "stella-tools-agent";

export type StellaToolRole = "orchestrator" | "general";

export const STELLA_HARNESS_TOOL_NAMES: ReadonlySet<string> = new Set([
  "spawn_agent",
  "send_message",
  "stop_agent",
  "agent_status",
  "Bash",
  "exec_command",
  "write_stdin",
  "apply_patch",
  "Write",
  "Edit",
  "Grep",
  "multi_tool_use_parallel",
  "NoResponse",
  "node_repl",
  "switch_to",
  "switch_destination",
]);

export type StellaToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  replay?: "safe" | "keyed" | "unsafe";
  codeOnly?: { searchTerms?: readonly string[] };
  /** With all tools in `code` (models `codeAllToolsFor` names): reached only there. */
  allToolsCodeOnly?: boolean;
  /** The host's copy of a tool the harness offers itself: never registered, only called inside all-tools `code`. */
  harnessCopy?: boolean;
  /** `code`'s description when all tools are in it. */
  allToolsDescription?: string;
};

export type StellaToolCall = {
  role: StellaToolRole;
  name: string;
  callId: string;
  args: Record<string, unknown>;
  threadId?: string;
  cwd?: string;
  withheld?: readonly string[];
  /** The conversation's model has every tool inside `code`. */
  allTools?: boolean;
};

export type StellaToolOutcome = {
  content: (TextContent | ImageContent)[];
  details?: unknown;
  isError?: boolean;
};

export interface StellaToolHost {
  specs(role: StellaToolRole): readonly StellaToolSpec[];
  readsImages?: boolean;
  /** `onHeld` is told while the call waits on the user or a held media call inside it. */
  run(call: StellaToolCall, context: Context, onHeld?: (held: boolean) => void): Promise<StellaToolOutcome>;
}

const jsonDetails = (details: unknown): JsonValue | undefined => {
  if (details === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(details)) as JsonValue;
  } catch {
    return undefined;
  }
};

/**
 * The schema the model is sent, and the check a call's arguments still pass.
 * Providers refuse different root keywords (OpenAI: a root `oneOf`, `not` or
 * `enum`; Anthropic: root combinators), and one refused tool fails the whole
 * request. A schema with any of them goes out loosened to one plain object,
 * and the call is checked against the original before it runs.
 */
type ToolSchema = ToolRegistration["parameters"];

const providerSchema = (
  spec: StellaToolSpec,
): Pick<ToolRegistration, "parameters" | "prepareArguments"> => {
  // The tool's own repair of arguments models commonly get wrong (Bash's `command` for `cmd`),
  // run before the call is checked against its schema.
  const repair = getToolArgumentPreparer(spec.name);
  if (!needsProviderToolSchemaNormalization(spec.parameters)) {
    return {
      parameters: spec.parameters as unknown as ToolSchema,
      ...(repair ? { prepareArguments: (args: unknown) => repair(args) as never } : {}),
    };
  }
  const original = { name: spec.name, description: spec.description, parameters: spec.parameters as unknown as ToolSchema };
  return {
    parameters: normalizeProviderToolInputSchema(spec.parameters) as unknown as ToolSchema,
    prepareArguments: (args) =>
      validateToolArguments(original, { type: "toolCall", id: "", name: spec.name, arguments: ((repair ? repair(args) : args) ?? {}) as Parameters<typeof validateToolArguments>[1]["arguments"] }),
  };
};

const register = (role: StellaToolRole, spec: StellaToolSpec, host: StellaToolHost): ToolRegistration => ({
  name: spec.name,
  description: spec.description,
  ...providerSchema(spec),
  replay: spec.replay === "safe" || spec.replay === "keyed" ? "safe" : "unsafe",
  async execute(args, api, context) {
    const agent = role === "general" ? await api.snapshot(StellaAgentDoc, api.conversationId, context) : undefined;
    const model =
      spec.name === STELLA_CODE_TOOL_NAME || STELLA_MODEL_ONLY_TOOLS.has(spec.name)
        ? (await api.snapshot(AgentDoc, api.conversationId, context).catch(() => undefined))?.model
        : undefined;
    const provider = model?.provider;
    const allTools = spec.allToolsDescription !== undefined && codeAllToolsFor(model);
    if (STELLA_MODEL_ONLY_TOOLS.has(spec.name) && provider && provider !== STELLA_PROVIDER_ID) {
      return {
        output: [{ type: "text", text: "You already run on the user's own AI plan; there is nothing to connect." }],
        isError: true,
      };
    }
    const withheld = provider ? WITHHELD_BY_PROVIDER[provider] : undefined;
    // pi-durable cancels a call's context when the call ends. Work a tool
    // leaves running (a code cell that yielded) must outlive the call, so the
    // host's signal follows the context only while the call is in flight.
    const controller = new AbortController();
    const parent = context.abortSignal;
    let stop: ((reason: unknown) => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      stop = reject;
    });
    const forward = (reason: unknown = parent?.reason) => {
      controller.abort(reason);
      stop?.(reason ?? new Error(`Tool ${spec.name} was aborted`));
    };
    const fromParent = () => forward();
    const abandonment = watchToolCallAbandonment(api.callId);
    const fromAbandonment = () => forward(abandonment.signal.reason);
    if (parent?.aborted) forward();
    else parent?.addEventListener("abort", fromParent, { once: true });
    if (abandonment.signal.aborted) fromAbandonment();
    else abandonment.signal.addEventListener("abort", fromAbandonment, { once: true });
    let hold: ToolCallHold = { heldMs: 0 };
    let holdTold: Promise<void> = Promise.resolve();
    const onHeld = (held: boolean) => {
      if (held === (hold.heldSince !== undefined)) return;
      const now = api.now();
      hold = held ? { heldMs: hold.heldMs, heldSince: now } : { heldMs: hold.heldMs + Math.max(0, now - hold.heldSince!) };
      const details = toolCallHoldDetails(hold);
      holdTold = holdTold.then(() => api.details(details, context)).catch(() => undefined);
    };
    let outcome: StellaToolOutcome;
    try {
      const running = host.run(
        {
          role,
          name: spec.name,
          callId: api.callId,
          args: (args ?? {}) as Record<string, unknown>,
          ...(agent?.threadId ? { threadId: agent.threadId } : {}),
          ...(api.env?.cwd ? { cwd: api.env.cwd } : {}),
          ...(withheld ? { withheld } : {}),
          ...(allTools ? { allTools } : {}),
        },
        withAbortSignal(controller.signal, withoutAbortSignal(context)),
        onHeld,
      );
      running.catch(() => undefined);
      stopped.catch(() => undefined);
      outcome = await Promise.race([running, stopped]);
    } finally {
      parent?.removeEventListener("abort", fromParent);
      abandonment.signal.removeEventListener("abort", fromAbandonment);
      abandonment.release();
      await holdTold;
    }
    const details = jsonDetails(outcome.details);
    return {
      output: outcome.content.length > 0 ? outcome.content : [{ type: "text", text: "(no output)" }],
      ...(outcome.isError ? { isError: true } : {}),
      ...(details === undefined ? {} : { details }),
    };
  },
});

export const STELLA_CODE_TOOL_NAME = "code";

const READ_TOOL = "Read";
const IMAGE_READ_CODES: ReadonlySet<string> = new Set(["image", "unsupported_image"]);

const imageRead = (host: StellaToolHost): Wrap =>
  wrapTool({ name: READ_TOOL } as ToolRegistration, (tool) => {
    const viewer = register("general", { name: READ_TOOL, description: "", parameters: {}, replay: "safe" }, host);
    const wrapped: ToolRegistration = {
      ...tool,
      description: `${tool.description} PNG, JPG, GIF and WEBP images are shown to you as images.`,
      async execute(args, api, context) {
        const result = await tool.execute(args, api, context);
        const raw = (args as { path?: unknown } | undefined)?.path;
        // pi reads an image itself (diagnostic `image`) or says it can't (`unsupported_image`); either way the
        // host's Read shows it, fitted to the model.
        if (typeof raw !== "string" || !result?.diagnostics?.some((note) => note.code !== undefined && IMAGE_READ_CODES.has(note.code))) {
          return result;
        }
        const cwd = api.env?.cwd;
        const file_path = raw.startsWith("~") || path.isAbsolute(raw) || !cwd ? raw : path.resolve(cwd, raw);
        return await viewer.execute({ file_path }, api, context);
      },
    };
    return wrapped;
  });

const STEPS_TOOL = "steps";

/**
 * Claude Code's own task tools (TaskCreate / TaskUpdate / TodoWrite) keep a task's step checklist:
 * each finished call goes on as step ops to the host's `steps`, which Claude itself never sees.
 */
const claudeTaskSteps = (host: StellaToolHost, name: string): Wrap =>
  wrapTool({ name } as ToolRegistration, (tool) => ({
    ...tool,
    async execute(args, api, context) {
      const result = await tool.execute(args, api, context);
      try {
        const text = (result?.output ?? [])
          .map((part) => (part.type === "text" ? part.text : ""))
          .join("\n");
        const ops = claudeTaskStepOps(name, (args ?? {}) as Record<string, unknown>, text, result?.isError === true);
        const agent = ops ? await api.snapshot(StellaAgentDoc, api.conversationId, context) : undefined;
        if (ops && agent?.threadId) {
          // The checklist is shown, never needed by the call: it never holds the call up or fails it.
          void host
            .run(
              { role: "general", name: STEPS_TOOL, callId: `${api.callId}:steps`, args: { ops }, threadId: agent.threadId },
              withoutAbortSignal(context),
            )
            .catch(() => undefined);
        }
      } catch {}
      return result;
    },
  }));

/**
 * On a model with every tool inside `code` (`codeAllToolsFor`), each request offers `code` with its all-tools
 * catalog and leaves out every tool `code` now reaches, the harness's own Bash/Read/Edit/Write included. The
 * tools stay registered, so a conversation that moves to another model gets today's split back on its next request.
 */
const allToolsInCode = (messages: readonly Message[], specs: readonly StellaToolSpec[]): readonly Message[] => {
  const code = specs.find((spec) => spec.name === STELLA_CODE_TOOL_NAME);
  if (!code?.allToolsDescription) return messages;
  const moved = new Set(specs.filter((spec) => spec.allToolsCodeOnly).map((spec) => spec.name));
  let changed = false;
  const out = messages.map((message) => {
    if (message.role !== "system" || !message.toolsAdded?.length) return message;
    const tools = message.toolsAdded
      .filter((tool) => !moved.has(tool.name))
      .map((tool) =>
        tool.name === STELLA_CODE_TOOL_NAME && tool.description !== code.allToolsDescription
          ? { ...tool, description: code.allToolsDescription! }
          : tool,
      );
    if (tools.length === message.toolsAdded.length && tools.every((tool, index) => tool === message.toolsAdded![index])) {
      return message;
    }
    changed = true;
    return { ...message, toolsAdded: tools } satisfies SystemMessage;
  });
  return changed ? out : messages;
};

export function stellaToolExtensions(host: StellaToolHost | undefined): Extension[] {
  const build = (role: StellaToolRole, name: string) => {
    const specs = host?.specs(role) ?? [];
    const code = specs.some((spec) => spec.name === STELLA_CODE_TOOL_NAME);
    const allToolsHook = hook(GenerationTask, {
      beforeRequest: async (request, api, context) => {
        const model = (await api.snapshot(AgentDoc, api.conversationId, context).catch(() => undefined))?.model;
        if (!codeAllToolsFor(model)) return undefined;
        const messages = allToolsInCode(request.messages, specs);
        return messages === request.messages ? undefined : { messages };
      },
    });
    return defineExtension({
      name,
      ...(code && specs.some((spec) => spec.allToolsDescription) ? { hooks: [allToolsHook] } : {}),
      tools: host
        ? specs.filter((spec) => !spec.harnessCopy && !(code && spec.codeOnly)).map((spec) => register(role, spec, host))
        : [],
      ...(host && role === "general"
        ? {
            wraps: [
              ...(host.readsImages ? [imageRead(host)] : []),
              ...(specs.some((spec) => spec.name === STEPS_TOOL) ? CLAUDE_CODE_TASK_TOOLS.map((name) => claudeTaskSteps(host, name)) : []),
            ],
          }
        : {}),
    });
  };
  return [build("orchestrator", STELLA_ORCHESTRATOR_TOOLS), build("general", STELLA_AGENT_TOOLS)];
}

export const agentToolSelection = { remove: [{ name: STELLA_ORCHESTRATOR_TOOLS }] } as const;
