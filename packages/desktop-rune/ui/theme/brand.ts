/**
 * Brand colours: the only literal colours allowed in ui/** outside the theme. Third-party marks
 * (providers, sign-in buttons) keep their owners' colours; everything else draws from theme tokens.
 */
export const brand = {
  /** OpenAI / ChatGPT green. */
  openai: "#10a37f",
  /** OpenRouter indigo. */
  openrouter: "#6467f2",
} as const;

/** A provider's tint for its single-colour glyph, by brand key. */
export const BRAND_TINTS: Record<string, string> = { openai: brand.openai, openrouter: brand.openrouter };
