import { app, type BrowserWindow } from "../../host/platform/index.ts";
import { UiStateStore } from "@stella/node-shared/ui-state/store";
import {
  sanitizeUiStateChanges,
  VIEW_STATE_KEY_PREFIX,
  type UiStateChanges,
} from "@stella/contracts/ui-state";
import {
  applyUiStateLocaleChanges,
  bindUiStateLocale,
} from "../services/i18n-service.js";
import { notifyFromWindow, subscribe, syncCall } from "./define.js";
import { uiStateKvChanged } from "./events.js";

export type UiStateKvApiOptions = {
  stellaDataDirPath: string;
  getAllWindows: () => BrowserWindow[];
};

const sharedAcrossWindows = (changes: UiStateChanges): UiStateChanges =>
  Object.fromEntries(
    Object.entries(changes).filter(([key]) => !key.startsWith(VIEW_STATE_KEY_PREFIX)),
  );

export const createUiStateKvApi = (options: UiStateKvApiOptions) => {
  const store = new UiStateStore(options.stellaDataDirPath);

  bindUiStateLocale(store);

  const broadcast = (
    changes: UiStateChanges,
    excludeWebContentsId?: number,
  ) => {
    if (Object.keys(changes).length === 0) return;
    applyUiStateLocaleChanges(changes);
    for (const window of options.getAllWindows()) {
      if (window.isDestroyed()) continue;
      if (
        excludeWebContentsId != null &&
        window.webContents.id === excludeWebContentsId
      ) {
        continue;
      }
      uiStateKvChanged.send(window.webContents, changes);
    }
  };

  store.onExternalChange((changes) => broadcast(changes));

  app.on("before-quit", () => {
    store.flushSync();
  });

  const dispose = () => {
    store.flushSync();
    store.dispose();
  };

  return {
    store,
    dispose,
    api: {
      uiState: {
        snapshot: syncCall((): Record<string, string> => store.snapshot()),
        apply: notifyFromWindow((caller, rawChanges: Record<string, string | null>) => {
          const changes = sanitizeUiStateChanges(rawChanges);
          if (!changes) return;
          broadcast(sharedAcrossWindows(store.apply(changes)), caller.sender.id);
        }),
        clear: notifyFromWindow((caller) => {
          broadcast(store.clear(), caller.sender.id);
        }),
        onChanged: subscribe(uiStateKvChanged),
      },
    },
  };
};
