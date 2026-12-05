import { mixOklch, sheet, radius, look, fontSize, font } from "../../theme";

export const useEngineConnectPrompt = sheet((c) => ({
  engineConnectPrompt: { py: 4, gap: 6 },
  engineConnectPromptInput: { ...look(fontSize.sm, font.sansWeight), py: 7, px: 11, w: "full", border: c.borderWeak, radius: radius.md, mono: true },
  engineConnectPromptHint: { ...look(fontSize.sm, font.sansWeight, { lh: 1.45 }), color: mixOklch(c.textBase, 70, c.textWeak) },
  engineConnectPromptError: { ...look(fontSize.sm, font.sansWeight), color: c.danger },
  engineConnectPromptActions: { justify: "end", gap: 6 },
  engineConnectPromptLink: { pad: 0, color: c.textBase, underline: true, cursor: "pointer" },
}));
