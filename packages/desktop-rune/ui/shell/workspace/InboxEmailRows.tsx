import { memo, useCallback, useMemo, useState } from "react";
import { gmailThreadUrl, type EmailPageItem } from "@stella/contracts/email-page";
import { openExternalUrl } from "@/platform/desktop/open-external";
import { useEmailFeature } from "@/features/email/email-feature";
import { useEmailPageView } from "@/features/email/email-unseen";
import { useT } from "@/shared/i18n";
import { Icon, Icons } from "../../kit";
import { derive, mixOklch, useTokens, type Tokens } from "../../theme";
import { minimizedTray } from "../dock/minimized-tray-store";
import { stripLook, useActivityScale, useActivityText } from "./activity-rows";
import { Reveal } from "./ActivityBoard";

const NO_ITEMS: readonly EmailPageItem[] = [];
const INITIAL_VISIBLE_EMAILS = 30;
const VISIBLE_EMAIL_STEP = 50;

const inboxEmailLook = (t: Tokens) =>
  derive(t, "inbox-email-rows", (k) => ({
    pillFill: mixOklch(k.c.foreground, k.dark ? 10 : 7, "transparent"),
    pillHover: mixOklch(k.c.foreground, k.dark ? 15 : 11, "transparent"),
    headColor: mixOklch(k.c.foreground, 44, "transparent"),
  }));

/** The connected Email page's `Needs you` items (none while Email is off or not connected), newest first. */
export function useInboxEmailItems(): readonly EmailPageItem[] {
  const items = useEmailPageView().value?.page.items;
  return useMemo(() => (items ? items.filter((item) => item.section === "needs_you").sort((a, b) => (b.mailAt ?? b.at) - (a.mailAt ?? a.at)) : NO_ITEMS), [items]);
}

const MAIL_ICON = Icons.stella.Mail;

const openEmail = () => minimizedTray.openSection("email");

function PillButton({ label, primary, onPress }: { label: string; primary?: boolean; onPress: () => void }) {
  const t = useTokens();
  const l = inboxEmailLook(t);
  const text = useActivityText();
  return (
    <box
      role="button"
      focusable
      label={label}
      h={26}
      px={11}
      radius={13}
      center
      fill={primary ? t.c.primary : l.pillFill}
      hover={primary ? undefined : l.pillHover}
      motion={{ dur: 0.12 }}
      hoverGroup
      onPress={onPress}
    >
      <text {...text.meta} weight={550} color={primary ? t.c.primaryForeground : t.c.textStrong} nowrap>
        {label}
      </text>
    </box>
  );
}

const InboxEmailRow = memo(function InboxEmailRow({ item, onNavigate }: { item: EmailPageItem; onNavigate?: () => void }) {
  const t = useTokens();
  const tr = useT();
  const l = stripLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  const [open, setOpen] = useState(false);
  const lineH = Math.round(s.title * 1.35);
  const title = item.from ? `${item.from}: ${item.title}` : item.title;
  const thread = item.threads?.[0];
  return (
    <col minW={0}>
      <row
        role="button"
        focusable
        label={title}
        expanded={open}
        align="start"
        gap={s.rowGap}
        minW={0}
        py={s.rowPy}
        px={s.rowPx}
        mx={-s.rowPx}
        radius={s.radius}
        hoverFill={l.hover}
        fill={open ? l.hover : undefined}
        motion={{ dur: 0.12 }}
        hoverGroup
        onPress={() => setOpen((v) => !v)}
      >
        <box w={s.iconBox} h={lineH} center shrink={false} inert>
          <Icon icon={MAIL_ICON} size={s.icon} strokeWidth={1.7} color={item.urgent ? t.c.primary : t.c.textWeak} hoverColor={t.c.textStrong} />
        </box>
        <col grow={1} minW={0} gap={2}>
          <text {...text.row} weight={500} color={t.c.textStrong} nowrap truncate minW={0}>
            {title}
          </text>
          {open ? null : (
            <text {...text.meta} color={t.c.textWeak} maxLines={2} minW={0}>
              {item.gist}
            </text>
          )}
        </col>
      </row>
      <Reveal open={open}>
        <col gap={10} pt={2} pb={s.rowPy + 2} pl={s.iconBox + s.rowGap} minW={0}>
          <text {...text.step} color={t.c.textBase} minW={0}>
            {item.detail ?? item.gist}
          </text>
          <row gap={6} align="center">
            <PillButton
              label={tr("email.title")}
              primary
              onPress={() => {
                setOpen(false);
                onNavigate?.();
                openEmail();
              }}
            />
            {thread ? <PillButton label={tr("email.section.openInGmail")} onPress={() => openExternalUrl(gmailThreadUrl(thread))} /> : null}
          </row>
        </col>
      </Reveal>
    </col>
  );
});

/** The connected Email page's `Needs you` rows inside the Inbox popover; each opens to its gist and a way into Email or Gmail. */
export function InboxEmailRows({ items, onNavigate }: { items: readonly EmailPageItem[]; onNavigate?: () => void }) {
  const [limit, setLimit] = useState(INITIAL_VISIBLE_EMAILS);
  const visible = useMemo(() => (items.length > limit ? items.slice(0, limit) : items), [items, limit]);
  const remaining = items.length - visible.length;
  const showMore = useCallback(() => setLimit((n) => n + VISIBLE_EMAIL_STEP), []);
  return (
    <>
      {visible.map((item) => (
        <InboxEmailRow key={item.id} item={item} onNavigate={onNavigate} />
      ))}
      {remaining > 0 ? (
        <row py={6} justify="center">
          <PillButton label={`+${remaining}`} onPress={showMore} />
        </row>
      ) : null}
    </>
  );
}

/** `Needs you` head for the Inbox popover; while Email is on it links to the Email page. */
export function InboxNeedsYouHead({ first, onNavigate }: { first?: boolean; onNavigate?: () => void }) {
  const t = useTokens();
  const tr = useT();
  const l = stripLook(t);
  const el = inboxEmailLook(t);
  const s = useActivityScale();
  const text = useActivityText();
  const emailOn = useEmailFeature();
  return (
    <row minH={Math.round(s.label * 1.45)} mt={first ? 0 : s.sectionMt} mb={s.sectionMb} pl={2} align="center" gap={2}>
      <text {...text.label} color={el.headColor} grow={1} minW={0} nowrap truncate>
        {tr("email.section.needsYou")}
      </text>
      {emailOn ? (
        <box
          role="button"
          focusable
          label={tr("email.title")}
          px={5}
          py={1}
          my={-2}
          mr={-5}
          radius={s.radius - 3}
          hoverFill={l.hover}
          motion={{ dur: 0.12 }}
          hoverGroup
          shrink={false}
          onPress={() => {
            onNavigate?.();
            openEmail();
          }}
        >
          <text {...text.label} color={t.c.textWeak} hoverColor={t.c.textStrong} nowrap>
            {tr("email.title")}
          </text>
        </box>
      ) : null}
    </row>
  );
}
