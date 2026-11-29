import { useSyncExternalStore } from "react";
import { useT } from "@/shared/i18n";
import { alpha } from "../../../../desktop-rune/ui/theme";
import { rt, useRn } from "../rn";

// The Apps tab's Apps / Views switch at the top bar's end (as the Files tab's grid/list toggle),
// published by the Apps list while it has views to switch to, and the shelf it shows.

export type AppsShelf = "apps" | "views";
type State = { toggle: boolean; shelf: AppsShelf };

let state: State = { toggle: false, shelf: "apps" };
const listeners = new Set<() => void>();

const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const read = () => state;

export const appsShelf = {
  showToggle: (shown: boolean) => {
    if (shown !== state.toggle) set({ toggle: shown });
  },
  set: (shelf: AppsShelf) => {
    if (shelf !== state.shelf) set({ shelf });
  },
};

export const useAppsShelf = () => useSyncExternalStore(subscribe, read, read).shelf;

const HEIGHT = 40;
const LABEL = rt(15, 600, -0.2);
const SHELVES: readonly AppsShelf[] = ["apps", "views"];
const LABEL_KEYS: Record<AppsShelf, string> = { apps: "app.apps.tabApps", views: "app.apps.viewsHeading" };

/** Two words, the chosen one on a soft pill, at the top bar's end. */
export function AppsTopBarAccessory() {
  const c = useRn();
  const t = useT();
  const { toggle, shelf } = useSyncExternalStore(subscribe, read, read);
  if (!toggle) return null;
  return (
    <row id="phone-apps-shelf" role="radiogroup" h={HEIGHT} mr={2} align="center">
      {SHELVES.map((entry) => {
        const selected = entry === shelf;
        return (
          <box key={entry} id={`phone-apps-shelf-${entry}`} role="radio" label={t(LABEL_KEYS[entry])} selected={selected} focusable h={HEIGHT - 4} px={13} radius={(HEIGHT - 4) / 2} center fill={selected ? alpha(c.text, c.dark ? 0.12 : 0.07) : alpha(c.text, 0)} motion={{ dur: 0.2, bounce: 0 }} onPress={() => appsShelf.set(entry)}>
            <text {...LABEL} color={selected ? c.text : c.textMuted} maxLines={1}>
              {t(LABEL_KEYS[entry])}
            </text>
          </box>
        );
      })}
    </row>
  );
}
