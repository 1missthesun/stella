import { isBackgroundUpkeepAnswer, type BackgroundUpkeepAnswer } from "@stella/contracts/upkeep";
import { getBackgroundUpkeep, setBackgroundUpkeep } from "@stella/node-shared/preferences/local-preferences";
import { subscribe } from "./define.js";
import { upkeepChoiceChanged } from "./events.js";

export type UpkeepApiOptions = {
  getStellaDataDir: () => string | null | undefined;
  getRunner: () => { resumeUpkeep(): Promise<void> } | null | undefined;
  /** Tells every window the choice changed. */
  changed: () => void;
};

/**
 * This computer's choice for Computer cleanup and Memory upkeep (contracts/upkeep.ts). The runtime asks for it ("ask")
 * when the first cleanup would start; the window asks the user once and answers here, which starts or lets go of the
 * held cleanup. The account's copy is the window's to keep in step (features/upkeep).
 */
export const createUpkeepApi = (options: UpkeepApiOptions) => ({
  upkeep: {
    getChoice: () => {
      const dir = options.getStellaDataDir();
      return { choice: dir ? getBackgroundUpkeep(dir) : null };
    },
    setChoice: (choice: BackgroundUpkeepAnswer) => {
      if (!isBackgroundUpkeepAnswer(choice)) throw new Error("Upkeep is turned on or off.");
      const dir = options.getStellaDataDir();
      if (!dir) throw new Error("Stella's data folder isn't ready yet.");
      const before = getBackgroundUpkeep(dir);
      const stored = setBackgroundUpkeep(dir, choice);
      if (stored !== before) {
        options.changed();
        void options.getRunner()?.resumeUpkeep().catch(() => undefined);
      }
      return { choice: stored };
    },
    onChoiceChanged: subscribe(upkeepChoiceChanged),
  },
});
