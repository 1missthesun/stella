import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { BrandIcon } from "@/ui/brand-icon";
import { Check } from "@/ui/icons";
import { Select } from "@/ui/select";
import { AuthDialog } from "@/global/auth/AuthDialog";
import { ClaudeLoginPrompt } from "@/features/claude/ClaudeLoginPrompt";
import { ClaudeCliInstallStatus } from "@/features/claude/ClaudeCliInstallStatus";
import { EngineConnectPrompt } from "@/features/cloud/EngineConnectPrompt";
import { AntigravitySignInPrompt } from "@/features/antigravity/AntigravitySignInPrompt";
import type { OnboardingChatAnswer } from "../onboarding-chat-flow";
import { selfHostDialogs } from "@/global/self-host/self-host-store";
import { useSignInCard, type SignInOption } from "./use-sign-in-card";
import "@/global/self-host/self-host.css";

type SignInCardProps = {
  active: boolean;
  answered: OnboardingChatAnswer | undefined;
  onAnswer: (answer: OnboardingChatAnswer) => void;
};

export function SignInCard({ active, answered, onAnswer }: SignInCardProps) {
  const card = useSignInCard({ active, answered, onAnswer });
  const { t, lensOn, busyOption, connected, keyForm } = card;
  const listRef = useRef<HTMLDivElement | null>(null);
  const [lens, setLens] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !lensOn) {
      setLens(null);
      return;
    }
    const row = list.querySelector<HTMLElement>(`[data-option="${lensOn}"]`);
    setLens(row ? { top: row.offsetTop, height: row.offsetHeight } : null);
  }, [lensOn, answered, card.options.length]);

  if (answered !== undefined) {
    return (
      <div className="obc-card" data-settled>
        <span className="obc-card__settled-icon">
          <Check size={15} />
        </span>
        <span className="obc-card__settled-text">
          <span className="obc-card__settled-title">{card.settled.title}</span>
          <span className="obc-card__settled-desc">{card.settled.description}</span>
        </span>
      </div>
    );
  }

  const renderRow = (option: SignInOption, index: number) => {
    const isConnected = connected[option.id];
    const isPending = busyOption === option.id;
    const isInUse = lensOn === option.id;
    return (
      <button
        key={option.id}
        type="button"
        className="obc-signin__row"
        data-option={option.id}
        data-connected={isConnected || undefined}
        data-in-use={isInUse || undefined}
        data-pending={isPending || undefined}
        disabled={!active || (busyOption !== null && !isPending)}
        aria-pressed={isInUse}
        aria-label={`${card.optionTitle(option.id)}, ${isPending ? t("common.loading") : card.rowAction(option.id)}`}
        style={{ animationDelay: `${index * 70}ms` }}
        onClick={() => (isPending ? undefined : card.handleRow(option.id))}
      >
        <span className="obc-signin__icon">
          <BrandIcon brand={option.brand} size={20} />
        </span>
        <span className="obc-signin__text">
          <span className="obc-signin__title">{card.optionTitle(option.id)}</span>
          <span className="obc-signin__desc">{card.optionDetail(option.id)}</span>
        </span>
        <span className="obc-signin__state">
          {isPending ? (
            <span className="obc-signin__spinner" aria-label={t("common.loading")} />
          ) : isConnected ? (
            <span className="obc-signin__badge">
              <svg viewBox="0 0 24 24" width={13} height={13} aria-hidden>
                <path d="M5 12.8 9.9 17.7 19 7.3" pathLength={24} />
              </svg>
              {card.rowAction(option.id)}
            </span>
          ) : (
            <span className="obc-signin__action">{card.rowAction(option.id)}</span>
          )}
        </span>
      </button>
    );
  };

  return (
    <div className="obc-card">
      <AuthDialog open={card.authOpen} onOpenChange={card.setAuthOpen} />
      <div className="obc-card__section">
        {card.selfHosted ? (
          <>
            <h3 className="obc-card__title self-host-onboarding__title">
              <Check size={15} aria-hidden="true" />
              {t("selfHost.onboarding.title", { name: card.serverName })}
            </h3>
            <p className="obc-card__body">
              {t(card.serverModels ? "selfHost.onboarding.bodyOptional" : "selfHost.onboarding.body")}
            </p>
          </>
        ) : (
          <>
            <h3 className="obc-card__title">{t("onboarding.chat.signin.title")}</h3>
            <p className="obc-card__body">{t("onboarding.chat.signin.body")}</p>
          </>
        )}
      </div>

      <div className="obc-signin" ref={listRef}>
        <span
          className="obc-signin__lens"
          data-visible={lens ? true : undefined}
          style={lens ? { transform: `translateY(${lens.top}px)`, height: lens.height } : undefined}
          aria-hidden="true"
        />
        {card.stellaOption ? renderRow(card.stellaOption, 0) : null}
        <p className="obc-signin__lead">
          {t("chat.connectPlan.pillLead")} {t("chat.connectPlan.pillAction")}
        </p>
        {card.options.map((option, index) => renderRow(option, index + 1))}
      </div>

      {keyForm.open ? (
        <form
          className="obc-signin__key-form"
          onSubmit={(event) => {
            event.preventDefault();
            keyForm.save();
          }}
        >
          <Select
            value={keyForm.provider}
            onValueChange={(value) => keyForm.setProvider(value)}
            aria-label={t("onboarding.chat.signin.options.apikey.title")}
            options={keyForm.providers}
          />
          <input
            className="obc-signin__key-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={keyForm.draft}
            placeholder={keyForm.placeholder}
            aria-label={t("onboarding.chat.signin.options.apikey.title")}
            onChange={(event) => keyForm.setDraft(event.target.value)}
            disabled={!active || keyForm.saving}
          />
          <Button
            type="submit"
            variant="primary"
            disabled={!active || keyForm.saving || !keyForm.draft.trim()}
          >
            {t("common.save")}
          </Button>
        </form>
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
        <p className="obc-card__fine">
          {t("onboarding.chat.signin.waiting")}{" "}
          <button type="button" className="obc-link-btn" onClick={card.handleCancel}>
            {t("common.cancel")}
          </button>
        </p>
      ) : card.error ? (
        <p className="obc-card__fine obc-card__fine--error" role="alert">
          {card.error}
        </p>
      ) : null}

      <div className="obc-actions">
        <Button
          type="button"
          variant="primary"
          disabled={!active || busyOption !== null}
          onClick={card.handleContinue}
        >
          {t("common.continue")}
        </Button>
        <span className="obc-actions__spacer" />
        {card.apiKeysAvailable ? (
          <button
            type="button"
            className="obc-actions__link"
            aria-expanded={keyForm.open}
            disabled={!active || (busyOption !== null && busyOption !== "apikey")}
            onClick={keyForm.toggle}
          >
            {t("onboarding.chat.signin.useApiKey")}
          </button>
        ) : null}
        {card.signIn ? (
          <button type="button" className="obc-actions__link" disabled={!active} onClick={card.signIn}>
            {t("onboarding.chat.signin.signIn")}
          </button>
        ) : null}
      </div>
      {card.serverState?.canSwitch && !card.serverState.selfHosted ? (
        <p className="obc-card__fine">
          <button
            type="button"
            className="self-host-signin-link"
            disabled={!active}
            onClick={() => selfHostDialogs.openConnect()}
          >
            {t("selfHost.onboarding.link")}
          </button>
        </p>
      ) : null}
    </div>
  );
}
