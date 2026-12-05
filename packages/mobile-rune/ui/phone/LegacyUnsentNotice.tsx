/// <reference path="../../js/natives.d.ts" />
import { useSyncExternalStore } from "react";
import { useChatComposer } from "@/context/use-chat-runtime";
import { useT } from "@/shared/i18n";
import { I18nProviderBase } from "@/shared/i18n/I18nProvider";
import { attachPathsToContext } from "../../../desktop-rune/ui/chat/attach-paths";
import { APP_TRACKING } from "../../../desktop-rune/ui/kit/compat";
import { Icon, Icons } from "../../../desktop-rune/ui/kit";
import { alpha, radius, ThemeProvider, useTokens } from "../../../desktop-rune/ui/theme";
import { legacyUnsent, type LegacyUnsent } from "../../js/legacy-unsent";
import { phoneP2p } from "../../js/p2p";
import { useComputerMode } from "../computer/computer-mode";
import { usePhoneInsets } from "./insets";
import { rt, useRn } from "./kit";

// Messages to a paired computer the app this one replaced hadn't sent yet (js/legacy-unsent.ts): a
// line above the composer while any are left (in a computer's chat, only that computer's), and a
// sheet listing them, each put back in the composer (text and files) to send from here, or discarded.
// The sheet is a layer of the window (PhoneRoot), over the composer's own text field.

const SHEET_RAISE = 90;
const SHEET_GAP = 10;
const SHEET_RADIUS = 12;

const F = {
  title: rt(17, 600, -0.4),
  close: rt(17, 600),
  lede: rt(14, 400, 0, 20),
  meta: rt(13, 500, 0, 18),
  body: rt(17, 400, -0.2, 22),
  file: rt(13, 400, 0, 18),
  action: rt(15, 600, -0.2),
} as const;

const useItems = () => useSyncExternalStore(legacyUnsent.subscribe, legacyUnsent.list, legacyUnsent.list);

/** The ones this chat shows: in a computer's chat, only that computer's. */
const useShown = () => {
  const all = useItems();
  const computer = useComputerMode();
  return computer ? all.filter((item) => item.computerId === computer) : all;
};

/** The open sheet, with what puts a message back in the composer of the chat it opened from. */
type Opened = { putBack: (item: LegacyUnsent) => void };
let opened: Opened | null = null;
const sheetListeners = new Set<() => void>();
const sheet = {
  open(next: Opened) {
    opened = next;
    sheetListeners.forEach((l) => l());
  },
  close() {
    if (!opened) return;
    opened = null;
    sheetListeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    sheetListeners.add(l);
    return () => void sheetListeners.delete(l);
  },
  read: () => opened,
};

export function LegacyUnsentNotice({ conversationId }: { conversationId: string | null }) {
  const t = useT();
  const tokens = useTokens();
  const items = useShown();
  const composer = useChatComposer();
  if (items.length === 0) return null;
  const putBack = (item: LegacyUnsent) => {
    const files = legacyUnsent.files(item);
    composer.setMessage(item.text);
    if (files.length > 0) void attachPathsToContext(files, composer.setChatContext, { conversationId });
    legacyUnsent.putBack(item.id);
    composer.requestFocus?.();
  };
  return (
    <>
      <row id="phone-legacy-unsent-notice" w="full" justify="center" px={8} mb={8}>
        <row role="status" w="full" align="center" gap={10} py={10} pl={14} pr={6} radius={radius["2xl"]} border={tokens.c.border} fill={tokens.c.surfaceInset}>
          <Icon icon={Icons.stella.AlertCircle} size={15} color={tokens.c.textWeak} />
          <text grow={1} shrink minW={0} size={13} lineHeight={18} tracking={APP_TRACKING} color={tokens.c.textStrong} maxLines={2} truncate>
            {items.length === 1 ? t("mobile.legacyUnsent.noticeOne") : t("mobile.legacyUnsent.noticeMany", { count: items.length })}
          </text>
          <box id="phone-legacy-unsent-review" role="button" focusable px={12} h={30} center radius={radius.full} pressFill={tokens.c.surfaceInset} label={t("mobile.legacyUnsent.review")} onPress={() => sheet.open({ putBack })}>
            <text size={13} weight={500} tracking={APP_TRACKING} color={tokens.c.textBase} nowrap>
              {t("mobile.legacyUnsent.review")}
            </text>
          </box>
        </row>
      </row>
    </>
  );
}

export function LegacyUnsentLayer() {
  const current = useSyncExternalStore(sheet.subscribe, sheet.read, sheet.read);
  const items = useShown();
  if (!current || items.length === 0) return null;
  return (
    <I18nProviderBase>
      <ThemeProvider>
        <LegacyUnsentSheet items={items} onPutBack={current.putBack} onClose={sheet.close} />
      </ThemeProvider>
    </I18nProviderBase>
  );
}

function LegacyUnsentSheet({ items, onPutBack, onClose }: { items: readonly LegacyUnsent[]; onPutBack: (item: LegacyUnsent) => void; onClose: () => void }) {
  const c = useRn();
  const t = useT();
  const insets = usePhoneInsets();
  const computers = phoneP2p.peers().computers;

  const where = (item: LegacyUnsent) => {
    const name = computers.find((computer) => computer.id === item.computerId)?.name;
    return name ? t("mobile.legacyUnsent.toComputer", { name }) : t("mobile.legacyUnsent.toYourComputer");
  };

  const putBack = (item: LegacyUnsent) => {
    onClose();
    onPutBack(item);
  };

  const fileLine = (item: LegacyUnsent) =>
    item.attachments
      .map((file) => (file.path ? file.name : t("mobile.legacyUnsent.fileGone", { name: file.name })))
      .join(" · ");

  return (
    <>
      <box fixed absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} raise={SHEET_RAISE} fill="rgba(0,0,0,0.35)" inert enter={{ opacity: 0, dur: 0.3, bounce: 0 }} />
      <col
        id="phone-legacy-unsent-sheet"
        role="dialog"
        label={t("mobile.legacyUnsent.title")}
        fixed
        absolute={{ left: 0, top: insets.top + SHEET_GAP, right: 0, bottom: 0 }}
        raise={SHEET_RAISE + 1}
        fill={c.background}
        corners={[SHEET_RADIUS, SHEET_RADIUS, 0, 0]}
        clip={SHEET_RADIUS}
        borderSides={[0.5, 0, 0, 0]}
        border={c.border}
        modal={{}}
        onDismiss={onClose}
        enter={{ y: 900, dur: 0.42, bounce: 0 }}
      >
        <col grow={1} minH={0} pb={insets.bottom}>
          <row align="center" justify="between" px={20} py={14} borderSides={[0, 0, 1, 0]} border={c.border} shrink={false}>
            <text role="heading" {...F.title} color={c.text}>
              {t("mobile.legacyUnsent.title")}
            </text>
            <box id="phone-legacy-unsent-close" role="button" focusable px={8} py={4} pressScale={0.97} onPress={onClose}>
              <text {...F.close} color={c.accent}>
                {t("mobile.common.done")}
              </text>
            </box>
          </row>
          <col grow={1} minH={0} scrollY pad={20} pb={40} gap={14}>
            <text {...F.lede} color={c.textMuted}>
              {t("mobile.legacyUnsent.lede")}
            </text>
            {items.map((item) => {
              const files = item.attachments.length > 0 ? fileLine(item) : "";
              return (
                <col key={item.id} id={`phone-legacy-unsent-${item.id}`} fill={c.surface} border={c.border} borderWidth={0.5} radius={12} pad={14} gap={8}>
                  <text {...F.meta} color={c.textMuted} maxLines={1} truncate>
                    {`${where(item)} · ${new Date(item.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`}
                  </text>
                  {item.text ? (
                    <text {...F.body} color={c.text} maxLines={6} truncate selectable>
                      {item.text}
                    </text>
                  ) : null}
                  {files ? (
                    <text {...F.file} color={c.textMuted} maxLines={2} truncate>
                      {files}
                    </text>
                  ) : null}
                  <row gap={10} mt={4}>
                    <box id={`phone-legacy-unsent-put-${item.id}`} role="button" focusable grow={1} h={40} center radius={radius.full} fill={c.accent} pressScale={0.98} label={t("mobile.legacyUnsent.putBack")} onPress={() => putBack(item)}>
                      <text {...F.action} color={c.accentForeground} nowrap>
                        {t("mobile.legacyUnsent.putBack")}
                      </text>
                    </box>
                    <box id={`phone-legacy-unsent-discard-${item.id}`} role="button" focusable px={18} h={40} center radius={radius.full} fill={alpha(c.text, 0.06)} pressScale={0.98} label={t("mobile.legacyUnsent.discard")} onPress={() => legacyUnsent.discard(item.id)}>
                      <text {...F.action} color={c.text} nowrap>
                        {t("mobile.legacyUnsent.discard")}
                      </text>
                    </box>
                  </row>
                </col>
              );
            })}
          </col>
        </col>
      </col>
    </>
  );
}
