// The model preferences Stella's pickers read and write. In another computer's chat, the chat's
// model is that computer's: it comes from its store (`engines.get`) and a pick goes back there
// (`engines.setExecution`), while everything else a picker holds (images, voice) stays this
// computer's own. Until that computer has said its model (an older one never does), pickers stay
// this computer's own. Pickers reload on `stella:local-model-preferences-changed`, which this
// fires when the chat or the computer's model changes.
import type { CloudExecutionSelection } from "@stella/contracts/agent-engine";
import { isUnsupportedEngineCall } from "@stella/contracts/backend/engines";
import type { BackendClient } from "@stella/contracts/backend/client";
import type { LocalModelPreferences } from "@stella/contracts/desktop/ipc-contract";
import { cloudExecutionFromLocal, localPatchForCloudExecution, sameCloudExecution } from "@/features/cloud/cloud-model-selection-mirror";
import { chatComputer, followChatComputer, noteChatComputerSelection, useChatComputerKnown } from "@/features/execution-placement/chat-computer";

/** What a pick sends to the computer, as its chat model; the rest of a patch stays here. */
const CHAT_MODEL_KEYS = new Set<keyof LocalModelPreferences>([
  "agentRuntimeEngine",
  "modelOverrides",
  "stellaConversationModelOverrides",
  "assistantPropagatedAgents",
  "reasoningEfforts",
  "stellaConversationReasoningEfforts",
  "codexModel",
  "codexModelExplicit",
  "codexReasoningEffort",
  "claudeCodeModel",
  "claudeCodeReasoningEffort",
]);

/** Every provider a computer routes to is its own. */
const EVERY_PROVIDER: ReadonlySet<string> = { has: () => true } as unknown as ReadonlySet<string>;

const system = () => window.electronAPI?.system;

const sameModel = (left: CloudExecutionSelection, right: CloudExecutionSelection): boolean =>
  left.engine === right.engine && left.provider === right.provider && left.model === right.model;

/** An effort change goes onto the model the computer holds when it arrives; returns the choice it holds then. */
const sendToComputer = async (
  client: BackendClient,
  execution: CloudExecutionSelection,
  current: CloudExecutionSelection,
): Promise<CloudExecutionSelection> => {
  if (sameModel(execution, current)) {
    try {
      return (await client.call("engines.setReasoningEffort", { reasoningEffort: execution.reasoningEffort })).selection;
    } catch (error) {
      if (!isUnsupportedEngineCall(error)) throw error;
    }
  }
  await client.call("engines.setExecution", { execution });
  return execution;
};

const withComputerModel = (device: LocalModelPreferences, selection: CloudExecutionSelection): LocalModelPreferences => ({
  ...device,
  ...localPatchForCloudExecution(device, selection),
});

/** Follows the open chat: another computer's chat makes the chat model that computer's. */
export const followModelChat = (conversationId: string | null, label?: string): void => followChatComputer(conversationId, label);

export const modelPreferences = {
  /** Whether picks go to another computer (the open chat is one of its chats, and it said its model). */
  remote: (): boolean => chatComputer() !== null,

  /** The preferences to show. */
  async get(): Promise<LocalModelPreferences | null> {
    const device = (await system()?.getLocalModelPreferences?.()) ?? null;
    const target = chatComputer();
    return device && target ? withComputerModel(device, target.selection) : device;
  },

  async set(patch: Partial<LocalModelPreferences>): Promise<LocalModelPreferences | null> {
    const target = chatComputer();
    if (!target) return (await system()?.setLocalModelPreferences?.(patch)) ?? null;
    const device = await system()?.getLocalModelPreferences?.();
    if (!device) throw new Error("This computer's model settings didn't load.");
    // This computer's own keys (images, voice) are saved first, whatever the chat model does.
    const own = Object.fromEntries(Object.entries(patch).filter(([key]) => !CHAT_MODEL_KEYS.has(key as keyof LocalModelPreferences)));
    const saved = Object.keys(own).length > 0 ? ((await system()?.setLocalModelPreferences?.(own)) ?? device) : device;
    // Only a pick of the chat's model or effort goes to the other computer.
    if (Object.keys(patch).length === Object.keys(own).length) return withComputerModel(saved, target.selection);
    const execution = cloudExecutionFromLocal({ ...withComputerModel(saved, target.selection), ...patch }, EVERY_PROVIDER);
    if (!execution) throw new Error("That model can't run on the other computer.");
    if (!sameCloudExecution(execution, target.selection)) {
      if (!target.client) throw new Error("The other computer isn't reachable.");
      const held = await sendToComputer(target.client, execution, target.selection);
      noteChatComputerSelection(target.conversationId, held);
      return withComputerModel(saved, held);
    }
    return withComputerModel(saved, execution);
  },
};

/** Whether this chat is another computer's and that computer has said which model it runs. */
export const useComputerModelKnown = (conversationId: string | null | undefined): boolean => useChatComputerKnown(conversationId);
