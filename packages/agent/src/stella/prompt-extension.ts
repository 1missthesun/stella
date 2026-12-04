import type { Context } from "@earendil-works/chord/context";
import { defineExtension, section, type HookRegistration, type PromptInput, type PromptSection } from "@earendil-works/pi-durable";
import {
  renderExecutionDestination,
  renderExecutionDevices,
  renderEmailAccess,
  renderEmotesAccess,
  renderMediaAccess,
} from "@stella/contracts/execution-context";
import { agentIdentityText } from "@stella/contracts/agent-messaging";
import { renderStellaPrompt, stellaPromptTools } from "@stella/contracts/stella-prompts";
import { slimWorkerHarness } from "@stella/contracts/worker-harness";
import {
  MAIN_MEMORY_DISPLAY_PATH,
  MAIN_MEMORY_INJECTED_MAX_CHARS,
} from "@stella/node-shared/memory/memory-layout";
import { shapeResidentMemoryDoc } from "@stella/node-shared/memory/resident-doc-shape";
import { responseLanguageSection } from "@stella/runtime/kernel/runner/locale-prompt";
import { StellaAgentDoc, type StellaAgentRole } from "./agent-doc.ts";
import { messageIdsHook } from "./message-ids.ts";
import { processableImagesHook } from "./processable-images.ts";
import {
  BUILT_IN_MODEL_SECTION,
  BUILT_IN_MODEL_TEXT,
  ENGINE_MODEL_SECTION,
  engineModelText,
  isBuiltInStellaModel,
  residentContextHook,
  runsOn,
} from "./resident-context.ts";
import type { StellaAccountState, StellaAgentPromptId, StellaContextSources } from "./context.ts";
import { SLIM_WORKER_PROMPT, SLIM_WORKER_PROMPT_TOOLS } from "./slim-worker-prompt.ts";
import { rulesDoc, standingRulesSection, startupDoc } from "./standing-rules.ts";

export const STELLA_PROMPT_EXTENSION = "stella-prompt";

export const promptBody = (source: string): string => {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(source);
  return (match ? source.slice(match[0].length) : source).trim();
};

const memoryDoc = (path: string, raw: string | undefined, maxChars: number): string | undefined =>
  startupDoc(path, raw === undefined ? undefined : shapeResidentMemoryDoc(raw, maxChars));

const role = async (input: PromptInput, context: Context): Promise<StellaAgentRole> =>
  (await input.read.snapshot(StellaAgentDoc, input.conversationId, context)) ?? { agentType: "orchestrator", depth: 0 };

const promptIdFor = (agent: StellaAgentRole): StellaAgentPromptId =>
  agent.agentType === "orchestrator" ? "agents/orchestrator.md" : "agents/general.md";

const AGENTS_MD_MAX_CHARS = 32_000;

type HomeFolders = { readonly home: string; readonly stellaHome: string };

const trimSeparators = (dir: string): string => dir.replace(/[\\/]+$/u, "");

/** Whether Stella's folder is `<home>/.stella`, the folder a shell or Claude Code reaches as `~/.stella`. */
const stellaHomeUnderHome = (folders: HomeFolders): boolean => {
  const home = trimSeparators(folders.home);
  const stellaHome = trimSeparators(folders.stellaHome);
  return stellaHome === `${home}/.stella` || stellaHome === `${home}\\.stella`;
};

/**
 * Prompts name Stella's files as `~/.stella/...`. When Stella's folder is elsewhere (an isolated
 * copy, a custom data folder) every tool would expand that `~` to the real home, so the prompt
 * names the folder itself instead.
 */
const stellaHomePaths = (folders: HomeFolders | undefined): ((text: string) => string) => {
  if (!folders || stellaHomeUnderHome(folders)) return (text) => text;
  const stellaHome = trimSeparators(folders.stellaHome);
  return (text) => text.replace(/~[\\/]\.stella(?![\w.-])/gu, () => stellaHome);
};

const homeFoldersLine = (folders: HomeFolders): string =>
  stellaHomeUnderHome(folders)
    ? `Your home folder \`~\` is ${folders.home} and \`~/.stella/\` is ${folders.stellaHome}; expand \`~\` from these when a path must be absolute, never from other paths you see.`
    : `Your home folder \`~\` is ${folders.home}. Stella's own folder is ${trimSeparators(folders.stellaHome)}, outside \`~\`: use its full path, never \`~/.stella\`.`;

const workingDirectory = async (
  input: PromptInput,
  context: Context,
  homeFolders: StellaContextSources["homeFolders"],
): Promise<string | undefined> => {
  const lines: string[] = [];
  const cwd = input.agent.cwd;
  const env = input.env;
  if (cwd && env && (await role(input, context)).agentType !== "orchestrator") {
    lines.push(
      `Your working directory is ${cwd}: shell commands and relative paths start there. You can still read and change files anywhere the work needs.`,
    );
    const file = await env.joinPath([env.cwd, "AGENTS.md"], context);
    const text = file.ok ? await env.readTextFile(file.value, context) : undefined;
    if (file.ok && text?.ok && text.value.trim()) {
      const body = text.value.trim();
      const shown =
        body.length > AGENTS_MD_MAX_CHARS
          ? `${body.slice(0, AGENTS_MD_MAX_CHARS)}\n\n[Truncated: read ${file.value} for the rest.]`
          : body;
      lines.push(`The project's instructions for agents, from ${file.value}:`, startupDoc(file.value, shown)!);
    }
  }
  if (homeFolders) lines.splice(Math.min(lines.length, 1), 0, homeFoldersLine(homeFolders));
  return lines.length > 0 ? lines.join("\n\n") : undefined;
};

const agentIdentity: PromptSection["render"] = async (input, context) => {
  const agent = await role(input, context);
  if (agent.agentType === "orchestrator" || !agent.threadId) return undefined;
  return agentIdentityText({
    threadId: agent.threadId,
    ...(agent.startedBy
      ? {
          startedBy: {
            threadId: agent.startedBy.threadId,
            label: agent.startedBy.label,
            ...(agent.startedBy.label === "Stella" ? { stella: true } : {}),
          },
        }
      : {}),
  });
};

const ACCOUNT_TEXT: Record<StellaAccountState, string> = {
  signed_in:
    "The user is signed in to their Stella account: conversations, memory, views, Drive and settings sync across their devices, and schedules run in the cloud while their computers are off.",
  signed_out: [
    "The user hasn't signed in to a Stella account, so everything stays on this computer: no sync, phone, web chat, Stella Drive or other devices, and schedules and tasks run only while Stella runs here.",
    "Don't describe or promise any of those as theirs. When one is what they want, say a free sign-in adds it (Sign in, top right).",
  ].join("\n"),
};

const orchestratorOnly = (
  render: (input: PromptInput, context: Context) => Promise<string | undefined>,
): PromptSection["render"] =>
  async (input, context) => ((await role(input, context)).agentType === "orchestrator" ? render(input, context) : undefined);

export function stellaPromptExtension(sources: StellaContextSources, imageBudgetHook?: HookRegistration) {
  const memory = (context: Context) => sources.memory(context);
  const localPaths = stellaHomePaths(sources.env === "cloud" ? undefined : sources.homeFolders);
  const sections: PromptSection[] = [
    section(
      "preamble",
      async (input, context) => {
        const agent = await role(input, context);
        if (agent.agentType !== "orchestrator" && slimWorkerHarness()) {
          const tools = stellaPromptTools(SLIM_WORKER_PROMPT_TOOLS, {
            history: (await sources.codeHistory?.(agent.agentType, context)) ?? false,
            memory: false,
          });
          return renderStellaPrompt(SLIM_WORKER_PROMPT, { env: sources.env, tools });
        }
        const source = await sources.agentPrompt(promptIdFor(agent), context);
        if (source === undefined) return undefined;
        const memoryOn = agent.agentType === "orchestrator" && (await memory(context)).enabled;
        const hasCode = input.agent.tools.some((tool) => tool.name === "code");
        const tools = stellaPromptTools(
          input.agent.tools.map((tool) => tool.name),
          {
            history: hasCode && ((await sources.codeHistory?.(agent.agentType, context)) ?? false),
            memory: memoryOn && hasCode,
          },
        );
        return renderStellaPrompt(promptBody(source), { env: sources.env, tools });
      },
      { tag: false },
    ),
    section(
      "personality",
      orchestratorOnly(async (_input, context) => startupDoc("~/.stella/PERSONALITY.md", await sources.personality(context))),
      { tag: false },
    ),
    section(
      "main-memory",
      orchestratorOnly(async (_input, context) => {
        const docs = await memory(context);
        if (!docs.enabled) return undefined;
        return memoryDoc(MAIN_MEMORY_DISPLAY_PATH, docs.main, MAIN_MEMORY_INJECTED_MAX_CHARS);
      }),
      { tag: false },
    ),
    section(
      "standing-rules",
      async (input, context) => {
        if ((await role(input, context)).agentType !== "orchestrator") return standingRulesSection(await sources.rules?.(context));
        const docs = await memory(context);
        return docs.enabled ? rulesDoc(docs.rules) : undefined;
      },
      { tag: false },
    ),
    section("skills", async (_input, context) => sources.skillsCatalog(context), { tag: false }),
    section("execution-devices", async (input, context) => {
      const orchestrator = (await role(input, context)).agentType === "orchestrator";
      if (!orchestrator && !input.agent.tools.some((tool) => tool.name === "switch_to" || tool.name === "switch_destination")) return undefined;
      const snapshot = await sources.executionContext(input.conversationId, context);
      return snapshot && renderExecutionDevices(snapshot, orchestrator ? "orchestrator" : "agent");
    }),
    section("execution-destination", async (input, context) => {
      const snapshot = await sources.executionContext(input.conversationId, context);
      return snapshot && renderExecutionDestination(snapshot);
    }),
    section(
      "account",
      async (_input, context) => {
        const state = await sources.account?.(context);
        return state && ACCOUNT_TEXT[state];
      },
    ),
    section(ENGINE_MODEL_SECTION, async (input) =>
      input.agent.model ? engineModelText(runsOn(input.agent.model.provider, input.agent.model.modelId, input.agent.thinkingLevel)) : undefined,
    ),
    section(
      BUILT_IN_MODEL_SECTION,
      orchestratorOnly(async (input) =>
        input.agent.model &&
        isBuiltInStellaModel(input.agent.model.provider, input.agent.model.modelId) &&
        input.agent.tools.some((tool) => tool.name === "connect_plan")
          ? BUILT_IN_MODEL_TEXT
          : undefined,
      ),
    ),
    section("working-directory", async (input, context) =>
      sources.env === "cloud" ? undefined : workingDirectory(input, context, sources.homeFolders),
    ),
    section("agent-identity", agentIdentity),
    section("media-access", async (input, context) => {
      const snapshot = await sources.executionContext(input.conversationId, context);
      return snapshot && renderMediaAccess(snapshot);
    }),
    section(
      "email",
      orchestratorOnly(async (input, context) => {
        const snapshot = await sources.executionContext(input.conversationId, context);
        return snapshot && renderEmailAccess(snapshot);
      }),
    ),
    section(
      "conversation-board",
      orchestratorOnly(async (_input, context) => {
        const board = await sources.board?.(context).catch(() => undefined);
        return board
          ? `Your board (\`board\` tool): the topics in play. Keep it current; it is shown to the user.\n${board}`
          : undefined;
      }),
    ),
    section(
      "emotes",
      orchestratorOnly(async (input, context) => {
        const snapshot = await sources.executionContext(input.conversationId, context);
        return snapshot && renderEmotesAccess(snapshot);
      }),
    ),
    section(
      "response-language",
      orchestratorOnly(async (_input, context) => responseLanguageSection(await sources.locale?.(context))?.text),
      { tag: false },
    ),
  ];
  return defineExtension({
    name: STELLA_PROMPT_EXTENSION,
    hooks: [processableImagesHook, ...(imageBudgetHook ? [imageBudgetHook] : []), residentContextHook, messageIdsHook],
    sections: sections.map((s) => ({
      ...s,
      render: async (input: PromptInput, context: Context) => {
        const text = await s.render(input, context);
        return text === undefined ? undefined : localPaths(text);
      },
    })),
  });
}
