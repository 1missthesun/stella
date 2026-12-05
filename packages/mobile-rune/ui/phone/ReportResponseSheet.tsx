/// <reference path="../../js/natives.d.ts" />
import { useState, useSyncExternalStore } from "react";
import { RESPONSE_REPORT_NOTE_MAX_CHARS, RESPONSE_REPORT_REASONS, RESPONSE_REPORT_TEXT_MAX_CHARS, type ResponseReportReason } from "@stella/contracts/backend/preferences";
import { backendClient } from "@/platform/backend/backend-client";
import { useT } from "@/shared/i18n";
import { I18nProviderBase } from "@/shared/i18n/I18nProvider";
import { Icon } from "../../../desktop-rune/ui/kit";
import { alpha, ThemeProvider } from "../../../desktop-rune/ui/theme";
import { glyph } from "./icons";
import { usePhoneInsets } from "./insets";
import { rt, useRn } from "./kit";

// Report response (Google Play's AI-generated content policy): from a reply's press-and-hold menu,
// a page sheet asks why (optional) and sends the reply's ids and its text as shown to
// `feedback.reportResponse`, where Stella's team reviews it. Signed in, the report carries the
// account; signed out (a paired computer's chat), it goes to the same server without one.

export type ReportTarget = { conversationId: string; messageId: string; text: string };

let target: ReportTarget | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const responseReport = {
  open(next: ReportTarget) {
    target = next;
    emit();
  },
  close() {
    if (!target) return;
    target = null;
    emit();
  },
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const read = () => target;

const F = {
  title: rt(18, 600, -0.4),
  close: rt(16, 600),
  lede: rt(14, 400, 0, 20),
  section: rt(13, 600, 0, 18),
  reason: rt(16, 400, -0.2),
  input: rt(15, 400, 0, 21),
  error: rt(13, 400, 0, 18),
  send: rt(15, 600, -0.3),
  sentTitle: rt(17, 600),
} as const;

const SHEET_RAISE = 90;
const SHEET_GAP = 10;
const SHEET_RADIUS = 12;
const ROW_H = 46;

const appPlatform = (): string => `${__native.env.platform === "ios" ? "iOS" : "Android"} ${__native.env.osVersion}`;

type Status = { kind: "editing" } | { kind: "sending" } | { kind: "sent" } | { kind: "failed"; message: string };

/** The sheet, over everything on the phone (PhoneRoot), with its own providers like ConnectComputerLayer. */
export function ReportResponseLayer() {
  const current = useSyncExternalStore(subscribe, read, read);
  if (!current) return null;
  return (
    <I18nProviderBase>
      <ThemeProvider>
        <ReportResponseSheet key={`${current.conversationId}:${current.messageId}`} target={current} />
      </ThemeProvider>
    </I18nProviderBase>
  );
}

function ReportResponseSheet({ target: report }: { target: ReportTarget }) {
  const c = useRn();
  const t = useT();
  const insets = usePhoneInsets();
  const [reason, setReason] = useState<ResponseReportReason | null>(null);
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "editing" });
  const sending = status.kind === "sending";
  const top = insets.top + SHEET_GAP;
  const close = () => responseReport.close();

  const submit = async () => {
    if (sending) return;
    setStatus({ kind: "sending" });
    try {
      const trimmedNote = note.trim();
      await backendClient.call("feedback.reportResponse", {
        conversationId: report.conversationId,
        messageId: report.messageId,
        response: report.text.slice(0, RESPONSE_REPORT_TEXT_MAX_CHARS),
        platform: appPlatform(),
        ...(reason ? { reason } : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
      });
      __native.post(JSON.stringify({ cmd: "haptic", kind: "success" }));
      setStatus({ kind: "sent" });
    } catch (e) {
      setStatus({ kind: "failed", message: e instanceof Error && e.message ? e.message : t("chat.tryAgainHint") });
    }
  };

  const field = { fill: c.surface, border: c.border, borderWidth: 0.5, radius: 12, px: 14, py: 12, ...F.input, color: c.text, placeholderColor: c.textMuted, caretColor: c.accent } as const;

  return (
    <>
      <box fixed absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} raise={SHEET_RAISE} fill="rgba(0,0,0,0.35)" inert enter={{ opacity: 0, dur: 0.3, bounce: 0 }} />
      <col
        id="phone-report-sheet"
        role="dialog"
        label={t("mobile.reportResponse.title")}
        fixed
        absolute={{ left: 0, top, right: 0, bottom: 0 }}
        raise={SHEET_RAISE + 1}
        fill={c.background}
        corners={[SHEET_RADIUS, SHEET_RADIUS, 0, 0]}
        clip={SHEET_RADIUS}
        borderSides={[0.5, 0, 0, 0]}
        border={c.border}
        modal={{}}
        onDismiss={close}
        enter={{ y: 900, dur: 0.42, bounce: 0 }}
      >
        <col grow={1} minH={0} pb={insets.bottom} keyboard={{ pad: [insets.bottom, 0] }}>
          <row align="center" justify="between" px={20} py={14} borderSides={[0, 0, 1, 0]} border={c.border} shrink={false}>
            <text role="heading" {...F.title} color={c.text}>
              {t("mobile.reportResponse.title")}
            </text>
            <box id="phone-report-close" role="button" focusable px={8} py={4} pressScale={0.97} onPress={close}>
              <text {...F.close} color={c.accent}>
                {status.kind === "sent" ? t("mobile.common.done") : t("common.cancel")}
              </text>
            </box>
          </row>
          {status.kind === "sent" ? (
            <col id="phone-report-sent" pad={20} pb={40} gap={12}>
              <text {...F.sentTitle} color={c.text}>
                {t("mobile.reportResponse.sentTitle")}
              </text>
              <text {...F.lede} color={c.textMuted}>
                {t("mobile.reportResponse.sentBody")}
              </text>
            </col>
          ) : (
            <col grow={1} minH={0} scrollY pad={20} pb={40} gap={14}>
              <text {...F.lede} color={c.textMuted}>
                {t("mobile.reportResponse.lede")}
              </text>
              <col gap={6}>
                <text {...F.section} color={c.textMuted}>
                  {t("mobile.reportResponse.reasonLabel")}
                </text>
                <col role="radiogroup" fill={c.surface} border={c.border} borderWidth={0.5} radius={12} clip={12}>
                  {RESPONSE_REPORT_REASONS.map((key, index) => {
                    const on = reason === key;
                    const label = t(`mobile.reportResponse.reasons.${key}`);
                    return (
                      <row
                        key={key}
                        id={`phone-report-reason-${key}`}
                        role="radio"
                        label={label}
                        checked={on}
                        focusable={!sending}
                        h={ROW_H}
                        px={14}
                        gap={10}
                        align="center"
                        {...(index === 0 ? {} : { borderSides: [0.5, 0, 0, 0] as const, border: c.border })}
                        pressFill={alpha(c.text, 0.06)}
                        onPress={sending ? undefined : () => setReason(on ? null : key)}
                      >
                        <text {...F.reason} color={c.text} grow={1} maxLines={1}>
                          {label}
                        </text>
                        {on ? <Icon icon={glyph("check")} size={18} color={c.accent} /> : null}
                      </row>
                    );
                  })}
                </col>
              </col>
              <input
                id="phone-report-note"
                label={t("mobile.reportResponse.noteLabel")}
                placeholder={t("mobile.reportResponse.notePlaceholder")}
                value={note}
                onInput={(v) => setNote(v.slice(0, RESPONSE_REPORT_NOTE_MAX_CHARS))}
                readOnly={sending}
                multiline
                minH={88}
                {...field}
              />
              {status.kind === "failed" ? (
                <text id="phone-report-error" {...F.error} color={c.danger}>
                  {`${t("mobile.reportResponse.failed")}: ${status.message}`}
                </text>
              ) : null}
              <row
                id="phone-report-send"
                role="button"
                label={sending ? t("mobile.reportResponse.sending") : t("mobile.reportResponse.send")}
                focusable={!sending}
                disabled={sending}
                mt={4}
                minH={44}
                px={24}
                py={12}
                radius={22}
                fill={c.danger}
                center
                opacity={sending ? 0.65 : 1}
                onPress={sending ? undefined : () => void submit()}
              >
                <text {...F.send} color="#ffffff">
                  {sending ? t("mobile.reportResponse.sending") : t("mobile.reportResponse.send")}
                </text>
              </row>
            </col>
          )}
        </col>
      </col>
    </>
  );
}
