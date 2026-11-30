// This computer's model for its own store (owner-store `localEngines`): the account's model choice
// (`CloudExecutionSelection`) read from and written to the model in its preferences, with the same
// mapping a signed-in computer uses to follow the account's choice.

import { watch } from "node:fs";
import type { CloudExecutionSelection } from "@stella/contracts/agent-engine";
import { getLocalModelPreferences, updateLocalModelPreferences, type LocalModelPreferencesSnapshot } from "@stella/node-shared/preferences/local-preferences";
import type { LocalEngineSource } from "@stella/owner-store/domains/local-engines";
import { cloudExecutionFromLocal, localPatchForCloudExecution } from "@/features/cloud/cloud-model-selection-mirror";

const PREFERENCES_FILE = "preferences.json";

/** Every provider this computer routes to is its own (no account decides which it may use). */
const EVERY_PROVIDER: ReadonlySet<string> = { has: () => true } as unknown as ReadonlySet<string>;

/** The model choice these preferences hold, as the account would name it. */
export const selectionOf = (preferences: LocalModelPreferencesSnapshot): CloudExecutionSelection | null =>
  cloudExecutionFromLocal(preferences, EVERY_PROVIDER);

export const localEngineSource = (root: string): LocalEngineSource => ({
  setExecution(execution) {
    const patch = localPatchForCloudExecution(getLocalModelPreferences(root), execution);
    return selectionOf(updateLocalModelPreferences(root, patch));
  },
});

/** Calls `changed` with this computer's preferences now and whenever they change. */
export const watchLocalPreferences = (root: string, changed: (preferences: LocalModelPreferencesSnapshot) => void): void => {
  const report = () => {
    try {
      changed(getLocalModelPreferences(root));
    } catch (error) {
      console.error("[local-owner] couldn't read this computer's preferences:", error);
    }
  };
  report();
  try {
    watch(root, { persistent: false }, (_event, name) => {
      if (name === PREFERENCES_FILE) report();
    });
  } catch (error) {
    console.error("[local-owner] couldn't watch this computer's preferences:", error);
  }
};
