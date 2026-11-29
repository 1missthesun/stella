import { useState } from "react";
import { useT } from "@/shared/i18n";
import { Icon } from "../../../../desktop-rune/ui/kit";
import { useTokens } from "../../../../desktop-rune/ui/theme";
import { AdaptiveGlass, GlassSheen, useGlassBackdrop } from "../../../../desktop-rune/ui/shell/glass";
import { phoneGlass, rt } from "../rn";
import { onboardingGlyph } from "./glyphs";

const FIELD = rt(16, 400, -0.1);

/** "Or just ask me something": whatever is sent here ends the onboarding as the chat's first message. */
export function OnboardingComposer({ disabled, onSend }: { disabled: boolean; onSend: (text: string) => void }) {
  const t = useT();
  const tokens = useTokens();
  const m = phoneGlass(tokens);
  const backdrop = useGlassBackdrop();
  const [text, setText] = useState("");
  const ready = text.trim().length > 0 && !disabled;
  const send = () => {
    const value = text.trim();
    if (!value || disabled) return;
    setText("");
    onSend(value);
  };

  return (
    <AdaptiveGlass>
      <row w="full" minH={50} pl={18} pr={9} gap={8} align="center" radius={25} fx={m.fx} fill={m.fill} border={m.border} onBackdrop={backdrop}>
        <GlassSheen radius={25} />
        <input
          id="phone-onboarding-composer"
          grow={1}
          minW={0}
          py={13}
          value={text}
          placeholder={t("mobile.onboarding.composerPlaceholder")}
          placeholderColor={tokens.c.textWeaker}
          readOnly={disabled}
          {...FIELD}
          color={tokens.c.textStrong}
          caretColor={tokens.c.primary}
          onInput={setText}
          onSubmit={send}
        />
        <box
          id="phone-onboarding-send"
          role="button"
          label={t("mobile.onboarding.send")}
          focusable={ready}
          w={32}
          h={32}
          radius={16}
          center
          shrink={false}
          fill={tokens.c.primary}
          opacity={ready ? 1 : 0.4}
          motion={{ dur: 0.2, bounce: 0 }}
          pressScale={0.9}
          onPress={ready ? send : undefined}
        >
          <Icon icon={onboardingGlyph("arrow-up")} size={15} color={tokens.c.primaryForeground} />
        </box>
      </row>
    </AdaptiveGlass>
  );
}
