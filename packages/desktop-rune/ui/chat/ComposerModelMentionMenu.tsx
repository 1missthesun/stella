import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState, type ForwardedRef } from "react";
import { readRecentModels, recordRecentModel } from "@/global/settings/lib/recent-models";
import {
  COMPOSER_ENGINE_MENTION_OPTIONS,
  filterComposerModelMentionOptions,
  resolveCurrentModelMentionValue,
  type ComposerModelMentionMenuHandle,
  type ComposerModelMentionOption,
  type ComposerModelMentionTrigger,
} from "@/app/chat/ComposerModelMentionMenu";
import { useT } from "@/shared/i18n";
import { BrandIcon } from "../kit/compat";
import { MENU_GLASS_RADIUS, menuGlass } from "../kit/menu-glass";
import { Surface } from "../looks/seams";
import { AppModeScope, fontSize, layer, look, useTokens } from "../theme";

type EngineMentionPreferences = { agentRuntimeEngine: "default" | "claude_code_local" | "codex_cli"; modelOverrides: Record<string, string> };

let cachedEngineMentionPreferences: EngineMentionPreferences | null = null;

const MENU_W = 300;
const MENU_MAX_H = 360;
/** The menu's inset, so its rows are pills concentric with its corner, as every dropdown menu. */
const MENU_PAD = 6 + 1;
const ITEM_RADIUS = MENU_GLASS_RADIUS - 7;
const ITEM_TEXT = look(fontSize.base, 500, { lh: 1.3 });

type ComposerModelMentionMenuProps = {
  trigger: ComposerModelMentionTrigger;
  /** The id of the composer input the menu opens above. */
  anchorTo: string;
  onSelect: (option: ComposerModelMentionOption) => void;
  onDismiss: () => void;
};

/** desktop-ui's `ComposerModelMentionMenu`: the engines an `@` mention can pick, above the composer input; the composer forwards its arrow, Enter, Tab and Escape keys. */
export const ComposerModelMentionMenu = forwardRef<ComposerModelMentionMenuHandle, ComposerModelMentionMenuProps>(function ComposerModelMentionMenu(props, ref) {
  return (
    <AppModeScope>
      <MentionMenuGlass {...props} handle={ref} />
    </AppModeScope>
  );
});

/** The menu in Stella's dropdown material (`menuGlass`, legible Liquid Glass, opaque under Reduce Transparency), so chat text behind it never reads through. */
function MentionMenuGlass({ trigger, anchorTo, onSelect, onDismiss, handle: ref }: ComposerModelMentionMenuProps & { handle: ForwardedRef<ComposerModelMentionMenuHandle> }) {
  const t = useT();
  const tokens = useTokens();
  const c = tokens.c;
  const glass = menuGlass(tokens);
  const [preferences, setPreferences] = useState<EngineMentionPreferences | null>(cachedEngineMentionPreferences);
  const [recentValues, setRecentValues] = useState(() => readRecentModels());
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const loadPreferences = async () => {
      const next = await window.desktop?.system?.getLocalModelPreferences?.();
      if (cancelled || !next) return;
      cachedEngineMentionPreferences = next;
      setPreferences(next);
    };
    void loadPreferences().catch(() => undefined);
    const handlePreferencesChanged = () => void loadPreferences().catch(() => undefined);
    window.addEventListener("stella:local-model-preferences-changed", handlePreferencesChanged);
    return () => {
      cancelled = true;
      window.removeEventListener("stella:local-model-preferences-changed", handlePreferencesChanged);
    };
  }, []);

  const currentValue = resolveCurrentModelMentionValue(preferences);
  const filteredOptions = useMemo(() => filterComposerModelMentionOptions(COMPOSER_ENGINE_MENTION_OPTIONS, trigger.query, { currentValue, recentValues }), [currentValue, recentValues, trigger.query]);
  const selectOption = useCallback(
    (option: ComposerModelMentionOption) => {
      setRecentValues(recordRecentModel(option.value));
      onSelect(option);
    },
    [onSelect],
  );
  const filteredOptionSignature = filteredOptions.map((option) => option.value).join("\u0000");

  useEffect(() => setActiveIndex(0), [filteredOptionSignature, trigger.query]);
  useEffect(() => setActiveIndex((current) => Math.min(current, Math.max(0, filteredOptions.length - 1))), [filteredOptions.length]);

  useImperativeHandle(
    ref,
    () => ({
      handleKeyDown(event) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          if (filteredOptions.length > 0) setActiveIndex((current) => (current + 1) % filteredOptions.length);
          return true;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          if (filteredOptions.length > 0) setActiveIndex((current) => (current - 1 + filteredOptions.length) % filteredOptions.length);
          return true;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          onDismiss();
          return true;
        }
        if ((event.key === "Enter" || event.key === "Tab") && filteredOptions[activeIndex]) {
          event.preventDefault();
          selectOption(filteredOptions[activeIndex]);
          return true;
        }
        return false;
      },
    }),
    [activeIndex, filteredOptions, onDismiss, selectOption],
  );

  return (
    <Surface slot="menu" as="col"
      id="composer-model-mention-options"
      role="listbox"
      label={t("app.chat.modelMention.enginesLabel")}
      anchor={{ to: anchorTo, side: "top", align: "start", gap: 8 }}
      raise={layer.menu}
      w={MENU_W}
      maxH={MENU_MAX_H}
      pad={MENU_PAD}
      radius={MENU_GLASS_RADIUS}
      border={glass.border}
      fx={glass.fx}
      fill={glass.fill}
      shadows={glass.shadows}
      enter={glass.enter}
    >
      <col w="full" minH={0} shrink scrollY align="stretch">
        {filteredOptions.map((option, index) => (
          <Surface slot="menu.item" as="row"
            key={option.value}
            id={`composer-model-mention-${index}`}
            role="option"
            selected={index === activeIndex}
            label={option.label}
            w="full"
            align="center"
            gap={10}
            px={12}
            py={8}
            radius={ITEM_RADIUS}
            fill={index === activeIndex ? glass.pill : undefined}
            motion={{ dur: 0.12 }}
            onHover={(inside) => inside && setActiveIndex(index)}
            onPress={() => selectOption(option)}
          >
            <box w={16} h={16} center shrink={false}>
              <BrandIcon brand={option.brand} size={16} />
            </box>
            <text {...ITEM_TEXT} color={index === activeIndex ? c.textStrong : c.textBase} grow={1} shrink minW={0} nowrap truncate>
              {option.label}
            </text>
          </Surface>
        ))}
        {filteredOptions.length === 0 ? (
          <text {...ITEM_TEXT} py={8} px={12} color={c.textWeak}>
            {t("app.chat.modelMention.noMatch")}
          </text>
        ) : null}
      </col>
    </Surface>
  );
}
