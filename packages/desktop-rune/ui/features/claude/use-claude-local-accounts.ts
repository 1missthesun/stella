import { useCallback, useEffect, useRef, useState } from "react";
import type { ClaudeLocalAccountsState } from "@stella/contracts/claude-local-accounts";

export function useClaudeLocalAccounts() {
  const available =
    typeof window !== "undefined" &&
    Boolean(window.desktop?.system?.listClaudeLocalAccounts);
  const [state, setState] = useState<ClaudeLocalAccountsState | null>(null);
  const mounted = useRef(true);

  const reload = useCallback(async () => {
    const list = window.desktop?.system?.listClaudeLocalAccounts;
    if (!list) return;
    try {
      const next = await list();
      if (mounted.current) setState(next);
    } catch {}
  }, []);

  useEffect(() => {
    mounted.current = true;
    void reload();
    const unsubscribe = window.desktop?.system?.onClaudeLocalAccountsChanged?.(() => {
      void reload();
    });
    return () => {
      mounted.current = false;
      unsubscribe?.();
    };
  }, [reload]);

  const configs = state?.configs ?? [];
  return {
    available,
    loaded: state !== null,
    cliInstalled: state?.cliInstalled ?? false,
    configs,
    activeConfigId: state?.activeConfigId ?? null,
    activeReason: state?.activeReason,
    attention: state?.attention,
    chosenEmail: state?.chosenEmail,
    signedIn: configs.some((config) => config.loggedIn),
    defaultSignedOut: configs.some((config) => config.isDefault && !config.loggedIn),
    signOut: async (configId: string) => {
      try {
        await window.desktop?.system?.signOutClaudeLocalConfig?.(configId);
      } finally {
        void reload();
      }
    },
    reload,
  };
}

