import { CONNECT_PLAN_FREE_ALLOWANCE_MESSAGE, CONNECT_PLAN_OFFER_ENABLED } from "./connect-plan-offer.js";

export const STELLA_USAGE_LIMIT_CODE = "usage_limit" as const;

export type StellaUsageLimitReason = "free_allowance" | "plan_limit";

export type StellaUsageLimit = {
  reason: StellaUsageLimitReason;
  message: string;
  retryAfterMs?: number;
};

export const STELLA_USAGE_LIMIT_TITLES: Record<StellaUsageLimitReason, string> = {
  free_allowance: "You've used your free usage",
  plan_limit: "You've reached your limit for now",
};

export const STELLA_USAGE_LIMIT_DESCRIPTIONS: Record<StellaUsageLimitReason, string> = {
  free_allowance: "Choose a Stella plan to keep going, or connect a ChatGPT, Claude or Gemini plan you already have.",
  plan_limit: "Stella pauses until your limit resets. Add extra credit or upgrade to keep going now.",
};

export const STELLA_USAGE_LIMIT_MESSAGES: Record<StellaUsageLimitReason, string> = {
  free_allowance: CONNECT_PLAN_OFFER_ENABLED
    ? CONNECT_PLAN_FREE_ALLOWANCE_MESSAGE
    : "You've used your free Stella allowance. Choose a plan or add credit to keep going.",
  // "plan's usage limit" is what clients from before 2026-12-01 recognise a plan limit by.
  plan_limit: "You've reached your plan's usage limit for now. Add extra credit or upgrade to keep going, or wait until it resets.",
};

export const isStellaUsageLimitReason = (value: unknown): value is StellaUsageLimitReason =>
  value === "free_allowance" || value === "plan_limit";

export const BILLING_UNAVAILABLE_CODE = "billing_unavailable" as const;
export const BILLING_UNAVAILABLE_MESSAGE =
  "Stella can't check your plan right now. We've been alerted and are fixing it; try again a little later.";

const FREE_ALLOWANCE_PATTERNS = [
  "free stella allowance",
  "free stella usage",
  "used your free usage",
  "free allowance",
  "free_allowance",
  "lifetime allowance",
] as const;

const PLAN_LIMIT_PATTERNS = [
  "plan's usage limit",
  "plan's limit for now",
  "plan usage limit reached",
  "plan limit reached",
  "paused for your plan",
  "\"code\":\"usage_limit\"",
  "usage_limit",
] as const;

export const stellaUsageLimitOf = (text: string | null | undefined): StellaUsageLimitReason | null => {
  const normalized = (text ?? "").toLowerCase();
  if (!normalized) return null;
  if (FREE_ALLOWANCE_PATTERNS.some((pattern) => normalized.includes(pattern))) return "free_allowance";
  if (PLAN_LIMIT_PATTERNS.some((pattern) => normalized.includes(pattern))) return "plan_limit";
  return null;
};

export const stellaUsageLimitText = (text: string | null | undefined): string | null => {
  const reason = stellaUsageLimitOf(text);
  if (!reason) return null;
  if (reason === "free_allowance" && CONNECT_PLAN_OFFER_ENABLED) return CONNECT_PLAN_FREE_ALLOWANCE_MESSAGE;
  const quoted = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text ?? "")?.[1];
  if (quoted) {
    const unquoted = quoted.replace(/\\(.)/g, "$1").trim();
    if (stellaUsageLimitOf(unquoted)) return unquoted;
  }
  const plain = (text ?? "").trim();
  return plain && !/[{}]/.test(plain) && plain.length <= 240 ? plain : STELLA_USAGE_LIMIT_MESSAGES[reason];
};
