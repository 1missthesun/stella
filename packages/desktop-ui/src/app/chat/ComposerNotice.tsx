import { useEffect } from "react";
import { AlertCircle, KeyRound, LogIn, Sparkles, X } from "@/ui/icons";
import { Button } from "@/ui/button";
import {
  dismissComposerNotice,
  registerComposerNoticeSurface,
  useComposerNotice,
  type ComposerNoticeAction,
  type ComposerNoticeKind,
} from "@/features/chat/composer-notice-store";
import { useT } from "@/shared/i18n";
import { ClaudeSignInNotice } from "@/features/claude/ClaudeSignInNotice";
import { ConnectPlanNotice } from "@/features/chat/connect-plan/ConnectPlanNotice";
import { ConnectPlanPill } from "@/features/chat/connect-plan/ConnectPlanPill";
import { useLighterModelNotice } from "@/features/chat/connect-plan/use-lighter-model-notice";
import { FoundViaNotice } from "@/features/nudges/FoundViaNotice";
import { useConnectPlanHeadsUp } from "@/features/chat/connect-plan/use-connect-plan-heads-up";
import { useClaudeLoginHeadsUp } from "@/features/claude/use-claude-login-heads-up";
import "./composer-notice.css";

const KIND_ICON: Record<ComposerNoticeKind, typeof LogIn> = {
  "sign-in": LogIn,
  upgrade: Sparkles,
  limit: AlertCircle,
  provider: KeyRound,
};

export const ComposerNotice = ({
  compact = false,
  conversationId,
}: {
  compact?: boolean;
  conversationId?: string | null;
}) => {
  const t = useT();
  const notice = useComposerNotice(conversationId);
  const lighterText = useLighterModelNotice();

  useEffect(() => registerComposerNoticeSurface(), []);

  useConnectPlanHeadsUp(conversationId ?? null);
  useClaudeLoginHeadsUp();

  if (!notice) {
    if (compact) return null;
    if (lighterText) {
      return (
        <div className="connect-plan-pill" role="status" data-testid="lighter-model-notice">
          <span className="connect-plan-pill__lead">{lighterText}</span>
        </div>
      );
    }
    return <ConnectPlanPill conversationId={conversationId ?? null} />;
  }

  if (notice.connectPlan) {
    return (
      <ConnectPlanNotice
        key={notice.id}
        notice={notice}
        compact={compact}
        onDismiss={() => dismissComposerNotice(notice.id)}
      />
    );
  }

  if (notice.foundVia) {
    return (
      <FoundViaNotice
        key={notice.id}
        compact={compact}
        onClose={() => dismissComposerNotice(notice.id)}
      />
    );
  }

  if (notice.claudeSignIn) {
    return (
      <ClaudeSignInNotice
        key={notice.id}
        notice={notice}
        compact={compact}
        onDismiss={() => dismissComposerNotice(notice.id)}
      />
    );
  }

  const Icon = KIND_ICON[notice.kind];
  const iconSize = compact ? 14 : 16;
  const run = (action: ComposerNoticeAction) => {
    dismissComposerNotice(notice.id);
    action.onClick();
  };

  const inline = notice.kind === "limit";
  const actions =
    notice.action || notice.secondaryAction ? (
      <div className="composer-notice__actions">
        {notice.secondaryAction ? (
          <Button
            type="button"
            variant="ghost"
            className="pill-btn composer-notice__secondary"
            onClick={() => run(notice.secondaryAction!)}
          >
            {notice.secondaryAction.label}
          </Button>
        ) : null}
        {notice.action ? (
          <Button
            type="button"
            variant="primary"
            className="pill-btn pill-btn--primary composer-notice__primary"
            onClick={() => run(notice.action!)}
          >
            {notice.action.label}
          </Button>
        ) : null}
      </div>
    ) : null;

  return (
    <div
      className={`composer-notice composer-notice--${notice.kind}${compact ? " composer-notice--compact" : ""}`}
      role="status"
      data-testid="composer-notice"
    >
      <div className="composer-notice__icon" aria-hidden>
        <Icon size={iconSize} />
      </div>
      <div className="composer-notice__body">
        <p className="composer-notice__title">{notice.title}</p>
        {inline ? (
          <div className="composer-notice__row">
            <p className="composer-notice__sub">{notice.description ?? ""}</p>
            {actions}
          </div>
        ) : notice.description ? (
          <p className="composer-notice__sub">{notice.description}</p>
        ) : null}
      </div>
      {inline ? null : actions}
      <button
        type="button"
        className="composer-notice__dismiss"
        aria-label={t("common.close")}
        onClick={() => {
          dismissComposerNotice(notice.id);
          notice.onClose?.();
        }}
      >
        <X size={14} />
      </button>
    </div>
  );
};
