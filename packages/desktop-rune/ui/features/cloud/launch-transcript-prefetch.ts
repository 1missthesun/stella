// The launch read of the chat this account had open, started while the UI bundle evaluates (before
// the first render and auth bootstrap), so the first live commit can carry its rows. The cache is
// keyed by what this computer last confirmed (account scope, owner generation, open conversation);
// the conversation store takes the rows only when its own authority is exactly that one, and the
// cache client drops them on any cache change that could touch them (conversation-store.ts,
// cloud-conversation-cache-client.ts).
import {
  lastAccountScope,
  readActiveCloudConversationIdCache,
  readOwnerGeneration,
} from "./cloud-conversation-cache";
import { cloudConversationCacheClient } from "./cloud-conversation-cache-client";

/** Set on the host's global, which outlives UI swaps: only the process's first UI generation prefetches. */
const LAUNCH_PREFETCH_DONE = Symbol.for("stella.launchTranscriptPrefetch");

const prefetchLaunchTranscript = (): void => {
  const host = globalThis as { [LAUNCH_PREFETCH_DONE]?: true };
  // A UI swap in a running app, not a launch.
  if (host[LAUNCH_PREFETCH_DONE] || globalThis.stella?.store.get().launched) return;
  host[LAUNCH_PREFETCH_DONE] = true;
  const accountScope = lastAccountScope();
  if (!accountScope) return;
  const ownerGeneration = readOwnerGeneration(accountScope);
  const conversationId = readActiveCloudConversationIdCache(accountScope);
  if (!ownerGeneration || !conversationId) return;
  cloudConversationCacheClient.prefetch({
    accountScope,
    ownerGeneration,
    conversationId,
  });
};

prefetchLaunchTranscript();