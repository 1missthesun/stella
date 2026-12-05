/** Built-in upkeep tasks Stella starts on her own; they don't count as the user's work. */
export const MEMORY_UPKEEP_DESCRIPTION = "Memory upkeep";
export const COMPUTER_CLEANUP_DESCRIPTION = "Computer cleanup";


/**
 * The model built-in upkeep runs on, by the user's own plan it runs on (Claude Code, ChatGPT, Antigravity), at
 * `UPKEEP_REASONING`: picked from a memory-tidy model bench where these made no wrong edits and smaller ones fixed
 * little or dropped true facts. A plan that lacks the model gets the one Stella picks for that plan, as every turn on it
 * does. Upkeep never runs on Stella's own models or on API keys.
 */
export const UPKEEP_MODELS: Readonly<Record<string, string>> = {
  "claude-code": "opus",
  chatgpt: "gpt-6.2-sol",
  antigravity: "gemini-4-neon",
};
export const UPKEEP_REASONING = "medium";
