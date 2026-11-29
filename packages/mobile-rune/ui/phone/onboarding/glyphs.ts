import type { IconData } from "../../../../desktop-rune/ui/kit";

// The onboarding's SF Symbols that ui/phone/icons.ts doesn't draw, in its style.

const g = (inner: string, width = 1.7) => `<g fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`;

const BODIES = {
  // hand.wave
  "hand-wave": g(
    `<path d="M8.4 11.2 6.3 9.1a1.5 1.5 0 0 0-2.1 2.1l4.6 4.6a6.4 6.4 0 0 0 9.1 0l.4-.4a6.4 6.4 0 0 0 0-9.1l-3-3a1.5 1.5 0 0 0-2.1 2.1"/><path d="m10.2 9.4-3.5-3.5a1.5 1.5 0 0 1 2.1-2.1l4.6 4.6"/><path d="m11.4 6.3-.9-.9a1.5 1.5 0 0 1 2.1-2.1l2.9 2.9"/><path d="M17.8 2.6a4 4 0 0 1 2.6 2.6M3.6 18.4a4 4 0 0 0 2.6 2.6"/>`,
  ),
  // gift
  gift: g(`<rect x="3.6" y="8" width="16.8" height="4.2" rx="1.2"/><path d="M5.2 12.2v6.6a1.6 1.6 0 0 0 1.6 1.6h10.4a1.6 1.6 0 0 0 1.6-1.6v-6.6M12 8v12.4"/><path d="M12 8C10.8 4.6 7.4 3.8 7 5.9 6.7 7.6 9.6 8 12 8Zm0 0c1.2-3.4 4.6-4.2 5-2.1.3 1.7-2.6 2.1-5 2.1Z"/>`),
  // asterisk
  asterisk: g(`<path d="M12 4v16M5.1 8l13.8 8M5.1 16l13.8-8"/>`, 2),
  // arrow.up
  "arrow-up": g(`<path d="M12 19.5V5M6 11l6-6 6 6"/>`, 2.3),
  // Stella's four-point star
  star: `<path d="M12 2.5c.8 5.2 4.3 8.7 9.5 9.5-5.2.8-8.7 4.3-9.5 9.5-.8-5.2-4.3-8.7-9.5-9.5 5.2-.8 8.7-4.3 9.5-9.5Z" fill="currentColor"/>`,
} as const;

export type OnboardingGlyph = keyof typeof BODIES;

const cache = new Map<string, IconData>();

export function onboardingGlyph(name: OnboardingGlyph): IconData {
  let hit = cache.get(name);
  if (!hit) {
    hit = { name: `phone/onboarding/${name}`, view: 24, body: BODIES[name] } as IconData;
    cache.set(name, hit);
  }
  return hit;
}
