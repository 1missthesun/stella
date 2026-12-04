import { BrandIcon, Button, Check, Form, Input, Press, Select, T, tx } from "../../../../kit/compat";
import { lazyScreen, useLazyReady } from "../../../../kit/lazy";
import { useOnboardingChat } from "../onboarding-chat.styles";
import { mixOklch, useTokens } from "../../../../theme";
import { useSelfHost } from "../../../self-host/self-host.styles";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ClaudeLoginPrompt } from "../../../claude/ClaudeLoginPrompt";
import { ClaudeCliInstallStatus } from "../../../claude/ClaudeCliInstallStatus";
import { EngineConnectPrompt } from "../../../cloud/EngineConnectPrompt";
import { AntigravitySignInPrompt } from "../../../antigravity/AntigravitySignInPrompt";
import type { OnboardingChatAnswer } from "@/global/onboarding/chat/onboarding-chat-flow";
import { useSignInCard, type SignInCardController, type SignInOption } from "@/global/onboarding/chat/cards/use-sign-in-card";
import { useLlmCredentials } from "@/global/settings/hooks/use-llm-credentials";
import { selfHostDialogs } from "@/global/self-host/self-host-store";

const AuthDialogView = lazyScreen(() => import("../../../auth/AuthDialog"), (module) => module.AuthDialog);

// Mounted only while the user opens "Use an API key" so fresh Starter boot makes zero
// vault IPCs, while saving still goes through the shared credential store for Settings.
function SignInApiKeyForm({
  active,
  keyForm,
  t,
}: {
  active: boolean;
  keyForm: SignInCardController["keyForm"];
  t: SignInCardController["t"];
}) {
  const s = useOnboardingChat();
  const credentials = useLlmCredentials();
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault();
        keyForm.saveWith(credentials.saveApiKey);
      }}
    >
      <row w="full" {...s.obcSigninKeyForm}>
        <box {...s.obcSigninKeyForm_select}>
          <Select
            value={keyForm.provider}
            onValueChange={(value) => keyForm.setProvider(value)}
            aria-label={t("onboarding.chat.signin.options.apikey.title")}
            options={keyForm.providers}
          />
        </box>
        <Input
          {...s.obcSigninKeyInput}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={keyForm.draft}
          placeholder={keyForm.placeholder}
          label={t("onboarding.chat.signin.options.apikey.title")}
          onChange={(event) => keyForm.setDraft(event.target.value)}
          disabled={!active || keyForm.saving}
        />
        <Button type="submit" variant="primary" disabled={!active || keyForm.saving || !keyForm.draft.trim()}>
          {t("common.save")}
        </Button>
      </row>
    </Form>
  );
}

type SignInCardProps = {
  active: boolean;
  answered: OnboardingChatAnswer | undefined;
  onAnswer: (answer: OnboardingChatAnswer) => void;
  onStartChat: () => void;
};

const CHECK_SVG = '<path d="M5 12.8 9.9 17.7 19 7.3" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>';
const SPINNER_SVG = (head: string, track: string) =>
  `<circle cx="9" cy="9" r="8" fill="none" stroke="${track}" stroke-width="2"/><path d="M2.343 3.343A8 8 0 0 1 15.657 3.343" fill="none" stroke="${head}" stroke-width="2"/>`;

export function SignInCard({ active, answered, onAnswer, onStartChat }: SignInCardProps) {
  const s = useOnboardingChat();
  const tokens = useTokens();
  const sSelfHost = useSelfHost();
  const card = useSignInCard({ active, answered, onAnswer });
  const { t, lensOn, busyOption, connected, keyForm } = card;
  const authReady = useLazyReady(card.authOpen, AuthDialogView);

  const listY = useRef(0);
  const rowRects = useRef(new Map<string, { y: number; h: number }>());
  const [lens, setLens] = useState<{ top: number; height: number } | null>(null);
  const placeLens = useCallback(() => {
    const row = lensOn ? rowRects.current.get(lensOn) : undefined;
    if (!row) {
      setLens((prev) => (prev === null ? prev : null));
      return;
    }
    const top = row.y - listY.current;
    const height = row.h;
    setLens((prev) => (prev && prev.top === top && prev.height === height ? prev : { top, height }));
  }, [lensOn]);
  useLayoutEffect(() => placeLens(), [placeLens, answered]);

  if (answered !== undefined) {
    return (
      <row {...s.obcCard} {...s.obcCardSettled}>
        <row {...s.obcCardSettledIcon}>
          <Check size={15} color={s.obcCardSettledIcon.color} />
        </row>
        <col {...s.obcCardSettledText}>
          <T {...s.obcCardSettledTitle}>{card.settled.title}</T>
          <T {...s.obcCardSettledDesc}>{card.settled.description}</T>
        </col>
      </row>
    );
  }

  const renderRow = (option: SignInOption) => {
    const isConnected = connected[option.id];
    const isPending = busyOption === option.id;
    const isInUse = lensOn === option.id;
    const disabled = !active || (busyOption !== null && !isPending);
    return (
      <Press {...s.obcSigninRow} key={option.id} onLayout={(r) => {
          rowRects.current.set(option.id, { y: r.y, h: r.h });
          if (option.id === lensOn) placeLens();
        }} disabled={disabled} selected={isInUse} label={`${card.optionTitle(option.id)}, ${isPending ? t("common.loading") : card.rowAction(option.id)}`} onPress={() => (isPending ? undefined : card.handleRow(option.id))} {...(isInUse ? s.obcSigninRowInUse : null)} {...(isPending ? s.obcSigninRowPending : null)} {...(disabled ? s.obcSigninRowDisabled : null)}>
        <box {...s.obcSigninIcon}>
          <BrandIcon brand={option.brand} size={20} />
        </box>
        <col {...s.obcSigninText}>
          <T {...tx(s.obcSigninRow)} {...s.obcSigninTitle}>
            {card.optionTitle(option.id)}
          </T>
          <T {...tx(s.obcSigninRow)} {...s.obcSigninDesc}>{card.optionDetail(option.id)}</T>
        </col>
        <row {...s.obcSigninState}>
          {isPending ? (
            <icon mr={8} svg={SPINNER_SVG(tokens.c.primary, mixOklch(tokens.c.foreground, 12, "transparent"))} name={`obc/spinner-${tokens.themeId}-${tokens.dark}`} view={18} size={18} spin={0.8} title={t("common.loading")} />
          ) : isConnected ? (
            <row {...s.obcSigninBadge} {...(isInUse ? s.obcSigninRowInUse_obcSigninBadge : null)} enter={{ opacity: 0, scale: 0.6, dur: 0.52, bounce: 0.35 }}>
              <icon svg={CHECK_SVG} name="obc/check" view={24} size={13} color={(isInUse ? s.obcSigninRowInUse_obcSigninBadge : s.obcSigninBadge).color} />
              {card.rowAction(option.id)}
            </row>
          ) : (
            <row {...s.obcSigninAction}>{card.rowAction(option.id)}</row>
          )}
        </row>
      </Press>
    );
  };

  return (
    <col {...s.obcCard}>
      {card.authOpen && authReady ? <AuthDialogView open onOpenChange={card.setAuthOpen} /> : null}
      <col {...s.obcCardSection}>
        {card.selfHosted ? (
          <>
            <row role="heading" {...s.obcCardTitle} {...sSelfHost.selfHostOnboardingTitle}>
              <Check size={15} color={s.obcCardTitle.color} />
              {t("selfHost.onboarding.title", { name: card.serverName })}
            </row>
            <T w="full" {...s.obcCardBody}>
              {t(card.serverModels ? "selfHost.onboarding.bodyOptional" : "selfHost.onboarding.body")}
            </T>
          </>
        ) : (
          <>
            <T role="heading" {...s.obcCardTitle}>{t("onboarding.chat.signin.title")}</T>
            <T w="full" {...s.obcCardBody}>{t("onboarding.chat.signin.body")}</T>
          </>
        )}
      </col>

      <col {...s.obcSignin} onLayout={(r) => {
          listY.current = r.y;
          placeLens();
        }}>
        <row {...s.obcSigninLens} {...(lens ? { y: lens.top, h: lens.height } : null)} {...(lens ? s.obcSigninLensVisible : null)} />
        {card.stellaOption ? renderRow(card.stellaOption) : null}
        <T w="full" {...s.obcSigninLead}>
          {t(card.options.some((option) => option.id === "gemini") ? "onboarding.chat.signin.planLead" : "onboarding.chat.signin.planLeadClaudeChatGpt")}
        </T>
        {card.options.map(renderRow)}
      </col>

      {keyForm.open ? (
        <SignInApiKeyForm active={active} keyForm={keyForm} t={t} />
      ) : null}

      {card.cliInstall.state.status === "installing" || card.cliInstall.state.status === "error" ? (
        <ClaudeCliInstallStatus state={card.cliInstall.state} onRetry={card.installClaudeThenSignIn} />
      ) : card.claudeLogin.open ? (
        <ClaudeLoginPrompt login={card.claudeLogin} />
      ) : card.connect.flow ? (
        <EngineConnectPrompt connect={card.connect} />
      ) : card.geminiPrompt ? (
        <AntigravitySignInPrompt antigravity={card.antigravity} onStart={card.retryGemini} />
      ) : card.pending === "chatgpt" ? (
        <row w="full" {...s.obcActions}>
          <T grow={1} shrink minW={0} {...s.obcCardFine}>
            {t("onboarding.chat.signin.chatgptWaiting")}
          </T>
          <Button size="small" variant="ghost" onClick={card.handleCancel}>
            {t("common.cancel")}
          </Button>
        </row>
      ) : card.error ? (
        <T w="full" {...s.obcCardFine} {...s.obcCardFineError} role="alert">
          {card.error}
        </T>
      ) : null}

      <row {...s.obcActions}>
        <Button variant="primary" size="large" disabled={!active || busyOption !== null} onClick={card.selfHosted ? card.openExtras : () => card.startChatting(onStartChat)}>
          {t(card.selfHosted ? "common.continue" : "onboarding.chat.extras.start")}
        </Button>
        {!card.selfHosted ? (
          <Button variant="ghost" size="small" disabled={!active || busyOption !== null} onClick={card.openExtras}>
            {t("onboarding.chat.signin.setupExtras")}
          </Button>
        ) : null}
        <row {...s.obcActionsSpacer} />
        {card.apiKeysAvailable ? (
          <Press {...s.obcActionsLink} {...(keyForm.open ? { color: tokens.c.textStrong } : null)} disabled={!active || (busyOption !== null && busyOption !== "apikey")} onPress={keyForm.toggle}>
            {t("onboarding.chat.signin.useApiKey")}
          </Press>
        ) : null}
        {card.signIn ? (
          <Press {...s.obcActionsLink} disabled={!active} onPress={card.signIn}>
            {t("onboarding.chat.signin.signInToStella")}
          </Press>
        ) : null}
      </row>
      {card.serverState?.canSwitch && !card.serverState.selfHosted ? (
        <T w="full" {...s.obcCardFine}>
          <Press text={tx(s.obcCardFine)} {...sSelfHost.selfHostSigninLink} disabled={!active} onPress={() => selfHostDialogs.openConnect()}>
            {t("selfHost.onboarding.link")}
          </Press>
        </T>
      ) : null}
    </col>
  );
}
