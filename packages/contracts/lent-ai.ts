/**
 * A draft copy's AI, lent by the Stella that started it. A task changing Stella runs its draft as a separate copy
 * (packages/desktop-rune/scripts/session.ts) that is never signed in to the person's account; the running Stella
 * answers that copy's AI on their behalf over loopback: Stella's gateway calls (their plan, or Starter AI) and their
 * model keys and logins. Secrets never leave it: the copy holds the lent capability and stand-in keys, and the
 * lender sends each request on with the real ones, only to that provider's own addresses.
 */

/** In a copy: the path of the lending Stella's endpoint file (read on every call, so a restart of that Stella is followed). */
export const LENT_AI_FILE_ENV = "STELLA_LENT_AI_FILE";
/** Where a Stella keeps its endpoint, under its data dir. */
export const LENT_AI_FILE_PARTS = ["state", "lent-ai.json"] as const;
/** The capability a copy's gateway requests carry; its fetch hands exactly those to the lender. */
export const LENT_AI_CAPABILITY = "stella-lent-ai";
export const LENT_AI_TOKEN_HEADER = "x-stella-lent-ai";
export const LENT_AI_TARGET_HEADER = "x-stella-lent-target";
export const LENT_AI_GATEWAY_PATH = "/gateway";
export const LENT_AI_CREDENTIALS_PATH = "/credentials";
export const LENT_AI_PROVIDER_PATH = "/provider";
export const LENT_AI_PROVIDER_SOCKET_PATH = "/provider-socket";

/** What a copy is given in place of a model key or login token. A JWT keeps its claims, which some clients read. */
export const LENT_AI_STAND_IN_PREFIX = "stella-lent-ai-key-";
const STAND_IN = /(?:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.)?stella-lent-ai-key-[A-Za-z0-9_-]{20,}/g;
/** Every stand-in in a header value or address, whole (a JWT's claims included). */
export const lentAiStandIns = (text: string): string[] => text.match(STAND_IN) ?? [];
/** The part of a stand-in that names what it stands for. */
export const lentAiStandInMark = (standIn: string): string => standIn.slice(standIn.indexOf(LENT_AI_STAND_IN_PREFIX));
export const replaceLentAiStandIns = (text: string, real: (standIn: string) => string): string => text.replace(STAND_IN, real);

export type LentAiEndpoint = { url: string; token: string; pid: number };

export const parseLentAiEndpoint = (text: string): LentAiEndpoint | null => {
  try {
    const value = JSON.parse(text) as Partial<LentAiEndpoint> | null;
    if (!value || typeof value.url !== "string" || typeof value.token !== "string") return null;
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(value.url) || value.token.length < 32) return null;
    return { url: value.url, token: value.token, pid: typeof value.pid === "number" ? value.pid : 0 };
  } catch {
    return null;
  }
};