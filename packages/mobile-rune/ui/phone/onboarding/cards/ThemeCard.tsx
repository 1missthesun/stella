import { useMemo, useRef } from "react";
import { useTheme, useThemeControl } from "@/context/theme-context";
import { useT } from "@/shared/i18n";
import { isHiddenOverlay, resolveThemeColors } from "../../../../../theme";
import { alpha } from "../../../../../desktop-rune/ui/theme";
import { glyph } from "../../icons";
import { rt } from "../../rn";
import { tapLight } from "../../chat-settings/kit";
import { Actions, Card, CardLabel, PrimaryAction, SecondaryAction, SettledCard, useOnboardingColors } from "../kit";

type ColorMode = "system" | "light" | "dark";
type ThemeEntry = ReturnType<typeof useTheme>["themes"][number];

const APPEARANCE: { value: ColorMode; labelKey: string }[] = [
  { value: "system", labelKey: "mobile.settings.appearance.system" },
  { value: "light", labelKey: "mobile.settings.appearance.light" },
  { value: "dark", labelKey: "mobile.settings.appearance.dark" },
];

const SWATCH = 44;
const SEGMENT_TEXT = rt(13.5, 600, -0.1);
const THEME_NAME = rt(13, 500, -0.1);

function ThemeSwatch({ theme, isDark, size }: { theme: ThemeEntry; isDark: boolean; size: number }) {
  const preview = resolveThemeColors(theme, isDark).colors;
  return (
    <box w={size} h={size} radius={size / 2} center shrink={false} fill={preview.background} border={preview.border} borderWidth={0.5} clip={size / 2}>
      <box w={size / 2} h={size / 2} radius={size / 4} fill={preview.primary} />
    </box>
  );
}

/** packages/mobile's SegmentedControl: the chosen segment's raised pill slides under the labels. */
function Segmented<V extends string>({ label, options, value, disabled, onChange }: { label: string; options: { value: V; label: string }[]; value: V; disabled: boolean; onChange: (next: V) => void }) {
  const c = useOnboardingColors();
  return (
    <row role="radiogroup" label={label} w="full" h={36} pad={2} radius={10} fill={c.muted} opacity={disabled ? 0.5 : 1}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <box
            key={option.value}
            id={`phone-onboarding-appearance-${option.value}`}
            role="radio"
            label={option.label}
            selected={on}
            focusable={!disabled}
            grow={1}
            basis={0}
            h="full"
            center
            onPress={disabled || on ? undefined : () => onChange(option.value)}
          >
            {on ? (
              <box
                absolute={{ left: 0, top: 0, right: 0, bottom: 0 }}
                radius={8}
                fill={c.dark ? alpha(c.text, 0.16) : c.background}
                shadows={[{ x: 0, y: 1, blur: 4, color: alpha("#000000", 0.1) }]}
                matched="phone-onboarding-appearance-pill"
                matchedInPlace
                motion={{ dur: 0.32, bounce: 0.12 }}
                inert
              />
            ) : null}
            <text {...SEGMENT_TEXT} color={on ? c.text : c.textMuted} maxLines={1}>
              {option.label}
            </text>
          </box>
        );
      })}
    </row>
  );
}

export function ThemeCard({ active, answered, onAnswer }: { active: boolean; answered: "done" | "skipped" | undefined; onAnswer: (answer: "done" | "skipped") => void }) {
  const t = useT();
  const c = useOnboardingColors();
  const theme = useTheme();
  const control = useThemeControl();
  const isDark = theme.resolvedColorMode === "dark";
  const initial = useRef({ colorMode: theme.colorMode, themeId: theme.selectedThemeId });
  const themes = useMemo(() => theme.themes.filter((entry) => !isHiddenOverlay(entry)), [theme.themes]);
  const selected = theme.themes.find((entry) => entry.id === theme.selectedThemeId);
  const modeLabel = t(APPEARANCE.find((option) => option.value === theme.colorMode)?.labelKey ?? "mobile.settings.appearance.system");

  if (answered) {
    return <SettledCard leading={selected ? <ThemeSwatch theme={selected} isDark={isDark} size={32} /> : undefined} icon={glyph("eye")} title={selected?.name ?? ""} description={modeLabel} />;
  }

  const changed = theme.colorMode !== initial.current.colorMode || theme.selectedThemeId !== initial.current.themeId;

  return (
    <Card>
      <col w="full" gap={10}>
        <CardLabel>{t("mobile.onboarding.theme.appearance")}</CardLabel>
        <Segmented
          label={t("mobile.onboarding.theme.appearance")}
          value={theme.colorMode as ColorMode}
          disabled={!active}
          options={APPEARANCE.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
          onChange={(next) => {
            tapLight();
            control.setColorMode(next);
          }}
        />
      </col>

      <col w="full" gap={10}>
        <CardLabel>{t("mobile.onboarding.theme.themes")}</CardLabel>
        <row w="full" wrap gap={8}>
          {themes.map((entry) => {
            const on = entry.id === theme.selectedThemeId;
            return (
              <box
                key={entry.id}
                id={`phone-onboarding-theme-${entry.id}`}
                role="radio"
                label={t("mobile.settings.useThemeLabel", { name: entry.name })}
                selected={on}
                focusable={active}
                w={SWATCH}
                h={SWATCH}
                center
                pressScale={0.9}
                onPress={!active || on ? undefined : () => {
                  tapLight();
                  control.setTheme(entry.id);
                }}
              >
                <box absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} radius={SWATCH / 2} border={c.text} borderWidth={2} opacity={on ? 1 : 0} scale={on ? 1 : 0.82} motion={{ dur: 0.28, bounce: 0.2 }} inert />
                <ThemeSwatch theme={entry} isDark={isDark} size={SWATCH - 8} />
              </box>
            );
          })}
        </row>
        <text key={theme.selectedThemeId} {...THEME_NAME} color={c.textMuted} enter={{ opacity: 0, dur: 0.2, bounce: 0 }}>
          {selected?.name ?? ""}
        </text>
      </col>

      <Actions>
        <PrimaryAction id="phone-onboarding-theme-done" label={t("mobile.onboarding.theme.confirm")} onPress={() => onAnswer(changed ? "done" : "skipped")} disabled={!active} />
        {changed ? (
          <SecondaryAction
            id="phone-onboarding-theme-reset"
            label={t("mobile.onboarding.theme.reset")}
            disabled={!active}
            onPress={() => {
              control.setColorMode(initial.current.colorMode);
              control.setTheme(initial.current.themeId);
              onAnswer("skipped");
            }}
          />
        ) : null}
      </Actions>
    </Card>
  );
}
