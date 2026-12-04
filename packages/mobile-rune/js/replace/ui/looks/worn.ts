import { buildTokens, type Tokens } from "../../../../../desktop-rune/ui/theme/tokens";
import type { LookDefinition } from "../../../../../desktop-rune/ui/looks/types";

type TokenInput = Parameters<typeof buildTokens>[0];

/** The phone does not ship desktop Looks; always uses Stella's own theme tokens. */
export function lookTokens(_look: LookDefinition, base: TokenInput): Tokens {
  return buildTokens(base);
}

export function useWornLook(): { look: LookDefinition | null; pending: boolean } {
  return { look: null, pending: false };
}

export function useLookRevision(_look: LookDefinition | null): number {
  return 0;
}
