/** Built-in upkeep tasks Stella starts on her own; they don't count as the user's work. */
export const MEMORY_UPKEEP_DESCRIPTION = "Memory upkeep";
export const COMPUTER_CLEANUP_DESCRIPTION = "Computer cleanup";

/**
 * Whether Computer cleanup and Memory upkeep run on their own. Nothing (null) until the user decides: the first time
 * either would start, it waits as "ask" and Stella asks once (UpkeepOptInDialog); "on" and "off" are the answer, and
 * Settings › Privacy changes it. Kept on the account (preferences key `background_upkeep`) and on each computer
 * (local preferences, the only copy when signed out); the account's answer wins where both are known.
 */
export type BackgroundUpkeepChoice = "on" | "off" | "ask";
export type BackgroundUpkeepAnswer = Exclude<BackgroundUpkeepChoice, "ask">;
export const BACKGROUND_UPKEEP_PREFERENCE_KEY = "background_upkeep";

export const backgroundUpkeepChoiceOf = (value: unknown): BackgroundUpkeepChoice | null =>
  value === "on" || value === "off" || value === "ask" ? value : null;

export const isBackgroundUpkeepAnswer = (value: unknown): value is BackgroundUpkeepAnswer =>
  value === "on" || value === "off";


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
