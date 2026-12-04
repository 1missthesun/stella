import type { ReactNode } from "react";
import { ThemeBackdrop } from "../../../../../desktop-rune/ui/theme/ThemeBackdrop";
import { useTheme } from "@/context/theme-context";

/** Phone does not ship desktop Looks; LookBackdrop always renders ThemeBackdrop. */
export const fontFile = (imported: string) => imported;

export function LookBackdrop() {
  const { gradientMode, gradientColor } = useTheme();
  return <ThemeBackdrop mode={gradientMode} colorMode={gradientColor} />;
}

export function LookDock() {
  return null;
}

export function LookOverlay() {
  return null;
}

export function LookSideDock(_props: { side: "end" | "top" | "bottom" }) {
  return null;
}

export function LookEmptyChat({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function LookRuntime() {
  return null;
}
