import { mixOklch, sheet, look, fontSize, font, radius } from "../theme";

export const useAgentModelPicker = sheet((c, t) => ({
  agentModelPicker: { grow: 1, shrink: true, minW: 0, gap: 10, minH: 0 },
  agentModelPickerBody: { grow: 1, shrink: true, minW: 0, minH: 0, justify: "start", scrollY: true },
  agentModelPickerHeader: { align: "center", justify: "between", gap: 8 },
  agentModelPickerSelectedControls: { grow: 1, shrink: true, minW: 0, gap: 6 },
  agentModelPickerEngineOptions: { px: 2, align: "center", justify: "end", gap: 16, minH: 24 },
  agentModelPickerEngineOption: { gap: 7 },
  agentModelPickerEngineOption_switchLabel: { ...look(fontSize.xs, font.sansWeight, { lh: 1.35 }), color: c.textWeak },
  agentModelPickerReasoning: { ...look(fontSize.xs, 500), grow: 1, shrink: true, minW: 0, align: "center", gap: 6, color: c.textWeak, nowrap: true },
  agentModelPickerReasoningIcon: { color: c.textWeak },
  agentModelPickerReasoningOptions: { pad: 2, grow: 1, shrink: true, minW: 0, gap: 2, radius: radius.full, scrollX: true },
  agentModelPickerReasoningOptions_button: { py: 5, px: 8, minH: 26, grow: 1, shrink: false, justify: "center", border: "#00000000", radius: radius.full, color: c.textWeak, motion: { dur: 0.12 }, hover: mixOklch(c.foreground, 6, "transparent"), hoverColor: c.textStrong, focusFill: mixOklch(c.foreground, 6, "transparent") },
  agentModelPickerReasoningOptions_buttonActive: { gradient: t.gradient.panel, border: c.panelSurfaceBorder, color: c.textStrong },
  agentModelPickerReasoningOptions_buttonDisabled: { opacity: 0.5 },
  agentModelPicker_modelPickerShell: { clip: 0, grow: 1, shrink: true, minW: 0, minH: 0 },
  agentModelPicker_engineScopedModelList: { grow: 1, shrink: true, minW: 0, minH: 0 },
  agentModelPickerConnection: { ...look(fontSize.xs, font.sansWeight, { lh: 1.4 }), pt: 4, pb: 6, px: 2, color: c.textWeak },
  agentModelPickerLoadError: { pt: 4, pb: 6, px: 2 },
}));
