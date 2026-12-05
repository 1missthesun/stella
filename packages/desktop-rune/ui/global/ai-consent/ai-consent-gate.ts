/**
 * Whether this client may send the person's data to AI services. Desktop and web agree to AI data
 * sharing through their own sign-up terms; the phone asks first (its stand-in in
 * packages/mobile-rune/js/ui-replace), as App Review 5.1.2(i) requires there.
 */
export const hasAiConsent = (_route: "cloud" | "computer" = "cloud"): boolean => true;

/** Resolves true once the person has agreed (asking if needed); false means nothing may be sent. */
export const requestAiConsent = async (_options: { route?: "cloud" | "computer" } = {}): Promise<boolean> => true;
