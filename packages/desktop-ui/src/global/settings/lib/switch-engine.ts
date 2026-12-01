import type { LocalModelPreferences } from "@stella/contracts/desktop/ipc-contract";
import {
  buildEngineRoutingPatch,
  buildEngineTransitionReasoningPatch,
  type ModelPickerEngine,
} from "./engine-model-routing";

export const engineSwitchPatch = (
  preferences: LocalModelPreferences,
  engine: ModelPickerEngine,
): Partial<LocalModelPreferences> => ({
  ...buildEngineRoutingPatch(preferences, engine),
  ...buildEngineTransitionReasoningPatch(preferences, engine),
});

export const switchEngine = async (engine: ModelPickerEngine): Promise<boolean> => {
  const system = window.electronAPI?.system;
  const preferences = await system?.getLocalModelPreferences?.();
  if (!system?.setLocalModelPreferences || !preferences) return false;
  if (preferences.agentRuntimeEngine === engine) return true;
  await system.setLocalModelPreferences(engineSwitchPatch(preferences, engine));
  window.dispatchEvent(new CustomEvent("stella:local-model-preferences-changed"));
  return true;
};
