// The model preferences Stella's pickers read and write. In another computer's chat, the chat's
// model is that computer's: it comes from its store (`engines.get`) and a pick goes back there
// (`engines.setExecution`), while everything else a picker holds (images, voice) stays this
// computer's own. Until that computer has said its model (an older one never does), pickers stay
// this computer's own. Pickers reload on `stella:local-model-preferences-changed`, which this
// fires when the chat or the computer's model changes.
import type { CloudExecutionSelection } from "@stella/contracts/agent-engine";
import type { EngineSettings } from "@stella/contracts/backend/engines";
import type { LocalModelPreferences } from "@stella/contracts/desktop/ipc-contract";
import { useSyncExternalStore } from "react";
import { cloudExecutionFromLocal, localPatchForCloudExecution, sameCloudExecution } from "@/features/cloud/cloud-model-selection-mirror";

const CHANGED_EVENT = "stella:local-model-preferences-changed";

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

type Computer = { conversationId: string; selection: CloudExecutionSelection | null; stop: () => void };

let computer: Computer | null = null;

/** The open computer chat, once its computer has said which model it runs. */
const known = (): (Computer & { selection: CloudExecutionSelection }) | null =>
  computer?.selection ? (computer as Computer & { selection: CloudExecutionSelection }) : null;

const system = () => window.electronAPI?.system;
const changed = () => window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
const ownerOf = (conversationId: string) => globalThis.stella?.host?.p2p?.conversations.owner(conversationId)?.client ?? null;

const withComputerModel = (device: LocalModelPreferences, selection: CloudExecutionSelection): LocalModelPreferences => ({
  ...device,
  ...localPatchForCloudExecution(device, selection),
});

/** Follows the open chat: another computer's chat makes the chat model that computer's. */
export function followModelChat(conversationId: string | null): void {
  const owned = conversationId && globalThis.stella?.host?.p2p?.conversations.owns(conversationId) ? conversationId : null;
  if ((computer?.conversationId ?? null) === owned) return;
  computer?.stop();
  computer = null;
  if (owned) {
    const client = ownerOf(owned);
    const next: Computer = { conversationId: owned, selection: null, stop: () => {} };
    computer = next;
    next.stop =
      client?.watch(
        "engines.get",
        {},
        (settings: EngineSettings) => {
          const selection = settings.selection ?? settings.execution;
          if (next.selection && sameCloudExecution(next.selection, selection)) return;
          next.selection = selection;
          if (computer === next) changed();
        },
        () => undefined,
      ) ?? (() => {});
  }
  changed();
}

export const modelPreferences = {
  /** Whether picks go to another computer (the open chat is one of its chats, and it said its model). */
  remote: (): boolean => known() !== null,

  /** The preferences to show. */
  async get(): Promise<LocalModelPreferences | null> {
    const device = (await system()?.getLocalModelPreferences?.()) ?? null;
    const target = known();
    return device && target ? withComputerModel(device, target.selection) : device;
  },

  async set(patch: Partial<LocalModelPreferences>): Promise<LocalModelPreferences | null> {
    const target = known();
    if (!target) return (await system()?.setLocalModelPreferences?.(patch)) ?? null;
    const device = await system()?.getLocalModelPreferences?.();
    if (!device) throw new Error("This computer's model settings didn't load.");
    const execution = cloudExecutionFromLocal({ ...withComputerModel(device, target.selection), ...patch }, EVERY_PROVIDER);
    if (!execution) throw new Error("That model can't run on the other computer.");
    const own = Object.fromEntries(Object.entries(patch).filter(([key]) => !CHAT_MODEL_KEYS.has(key as keyof LocalModelPreferences)));
    const saved = Object.keys(own).length > 0 ? ((await system()?.setLocalModelPreferences?.(own)) ?? device) : device;
    if (!sameCloudExecution(execution, target.selection)) {
      const client = ownerOf(target.conversationId);
      if (!client) throw new Error("The other computer isn't reachable.");
      await client.call("engines.setExecution", { execution });
      target.selection = execution;
    }
    return withComputerModel(saved, execution);
  },
};

const subscribe = (listener: () => void) => {
  window.addEventListener(CHANGED_EVENT, listener);
  return () => window.removeEventListener(CHANGED_EVENT, listener);
};

/** Whether this chat is another computer's and that computer has said which model it runs. */
export function useComputerModelKnown(conversationId: string | null | undefined): boolean {
  return useSyncExternalStore(subscribe, () => Boolean(conversationId && known()?.conversationId === conversationId));
}
