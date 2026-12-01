import { useEffect, useRef } from "react";
import { useClaudeLocalAccounts } from "@/features/claude/use-claude-local-accounts";
import { useChatGptProfiles } from "@/features/chatgpt/use-chatgpt-profiles";
import { useCloudEngines } from "@/features/cloud/cloud-engines-api";
import { useDesktopAuthSession } from "@/global/auth/services/auth-session";
import { DEFAULT_MODEL_BY_PROVIDER } from "@/global/settings/lib/provider-default-models";
import { switchEngine } from "@/global/settings/lib/switch-engine";

export function ManagedModelsFallback() {
  const claude = useClaudeLocalAccounts();
  const chatgpt = useChatGptProfiles();
  const session = useDesktopAuthSession();
  const signedIn = Boolean(
    (session.data as { user?: { id?: string } } | null | undefined)?.user?.id,
  );
  const engines = useCloudEngines(signedIn);
  // Signed in, this computer's model is the account's pick, which every device follows: a pick
  // the user already made stays, and only an account without one gets this computer's engine.
  const accountHasPick = !signedIn
    ? false
    : engines === undefined
      ? null
      : typeof engines.selectedAt === "number";
  const done = useRef(false);

  useEffect(() => {
    if (done.current || !claude.loaded || !chatgpt.loaded) return;
    if (accountHasPick !== false || session.isPending) return;
    const target = claude.signedIn ? "claude_code_local" : chatgpt.usable ? "codex_cli" : null;
    if (!target) return;
    done.current = true;
    void (async () => {
      const preferences = await window.electronAPI?.system?.getLocalModelPreferences?.();
      if (!preferences || (preferences.agentRuntimeEngine ?? "default") !== "default") return;
      const provider = preferences.modelOverrides?.orchestrator?.split("/")[0];
      if (provider && DEFAULT_MODEL_BY_PROVIDER[provider]) return;
      await switchEngine(target);
    })().catch(() => {
      done.current = false;
    });
  }, [accountHasPick, chatgpt.loaded, chatgpt.usable, claude.loaded, claude.signedIn, session.isPending]);

  return null;
}
