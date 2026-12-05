import { SettingsCard } from "../../settings/parts";
import { ChevronRight, Flow, Press, T, tx } from "../../kit/compat";
import { Button, DropdownMenu, IconButton, Icons, MenuItem } from "../../kit";
import { useAiAccounts } from "./ai-accounts.styles";
import { useId, useState, type ReactNode } from "react";
import { SettingsCardTitle } from "../../settings/settings-card-targets";
import { useViewState } from "@/platform/view-state/view-state";

export function AiProviderSection({
  id,
  titleKey,
  action,
  children,
  notes,
  details,
  detailsLabel,
}: {
  id: string;
  titleKey: string;
  action?: ReactNode;
  children: ReactNode;
  notes?: ReactNode;
  details?: ReactNode;
  detailsLabel?: string;
}) {
  const s = useAiAccounts();
  const [open, setOpen] = useViewState<boolean>(
    `settings.ai.${id}.open`,
    false,
    (value) => typeof value === "boolean",
  );
  return (
    <SettingsCard>
      <row {...s.aiProviderHead}>
        <SettingsCardTitle titleKey={titleKey} variant="provider" flush />
        {action ? <Flow shrink={false} minH={24} align="center">{action}</Flow> : null}
      </row>
      {children}
      {notes}
      {details && detailsLabel ? (
        <>
          <Press {...s.aiProviderMore} expanded={open} onPress={() => setOpen(!open)}>
            <ChevronRight size={14} {...s.aiProviderChevron} color={s.aiProviderMore.color} />
            {detailsLabel}
          </Press>
          {open ? <Flow vertical w="full" {...s.aiProviderDetails}>{details}</Flow> : null}
        </>
      ) : null}
    </SettingsCard>
  );
}

export function AiPrimaryAccount({
  name,
  meta,
  status,
  trailing,
  menu = [],
  menuLabel,
}: {
  name: ReactNode;
  meta?: ReactNode;
  status?: ReactNode;
  trailing?: ReactNode;
  /** The row's other actions (Manage usage), behind a ⋯. */
  menu?: AiMenuItem[];
  menuLabel?: string;
}) {
  const s = useAiAccounts();
  return (
    <row {...s.aiPrimary}>
      <col {...s.aiPrimaryText}>
        <T w="full" {...s.aiPrimaryName}>{name}</T>
        {meta ? <Flow w="full" {...s.aiPrimaryMeta}>{meta}</Flow> : null}
      </col>
      {status ? <Flow shrink={false} {...s.aiPrimaryStatus}>{status}</Flow> : null}
      {trailing}
      {menu.length > 0 ? <AiMoreMenu label={menuLabel ?? ""} items={menu} /> : null}
    </row>
  );
}

export function AiInUse({ label }: { label: string }) {
  const s = useAiAccounts();
  return (
    <Flow shrink={false} {...s.aiInUse}>
      <box {...s.aiInUseDot} />
      {label}
    </Flow>
  );
}

export function AiNote({ children, action }: { children: ReactNode; action?: ReactNode }) {
  const s = useAiAccounts();
  return (
    <Flow {...s.aiNote} role="note">
      <T {...tx(s.aiNote)} {...s.aiNoteText}>{children}</T>
      {action}
    </Flow>
  );
}

export function AiDetailsGroup({ label, children }: { label: string; children: ReactNode }) {
  const s = useAiAccounts();
  return (
    <col>
      <T w="full" {...s.aiDetailsGroupLabel}>{label}</T>
      {children}
    </col>
  );
}

export type AiMenuItem = { key: string; label: string; onSelect: () => void; destructive?: boolean; external?: boolean };

/** A row's other actions behind a ⋯ (kit IconButton, ghost sm). */
export function AiMoreMenu({ label, items, disabled }: { label: string; items: AiMenuItem[]; disabled?: boolean }) {
  const id = `ai-more-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      id={id}
      open={open}
      onOpenChange={setOpen}
      align="end"
      sideOffset={6}
      trigger={(trigger) => <IconButton id={trigger.id} icon={Icons.stella.MoreHorizontal} size="sm" label={label} expanded={trigger.open} disabled={disabled} onPress={trigger.toggle} />}
    >
      {items.map((item) => (
        <MenuItem key={item.key} icon={item.external ? Icons.stella.ExternalLink : undefined} destructive={item.destructive} onSelect={item.onSelect}>
          {item.label}
        </MenuItem>
      ))}
    </DropdownMenu>
  );
}

export function AiRow({
  name,
  meta,
  inUseLabel,
  onUse,
  useLabel,
  menuLabel,
  menu = [],
  busy,
  children,
  extra,
}: {
  name: string;
  meta?: ReactNode;
  inUseLabel?: string;
  onUse?: () => void;
  useLabel?: string;
  menuLabel?: string;
  menu?: AiMenuItem[];
  busy?: boolean;
  children?: ReactNode;
  extra?: ReactNode;
}) {
  const s = useAiAccounts();
  return (
    <row {...s.aiRow}>
      <col {...s.aiRowText}>
        <T w="full" {...s.aiRowName} title={name}>{name}</T>
        {meta ? <Flow w="full" {...s.aiRowMeta}>{meta}</Flow> : null}
        {extra}
      </col>
      <row {...s.aiRowControls}>
        {inUseLabel ? <AiInUse label={inUseLabel} /> : null}
        {onUse && useLabel ? (
          <Button size="sm" onPress={onUse} disabled={busy}>{useLabel}</Button>
        ) : null}
        {children}
        {menu.length > 0 ? <AiMoreMenu label={menuLabel ?? ""} items={menu} disabled={busy} /> : null}
      </row>
    </row>
  );
}

/** desktop-ui's `<span data-empty>` inside an `ai-primary__name`. */
export function AiEmptyName({ children }: { children?: ReactNode }) {
  const s = useAiAccounts();
  return <T {...s.aiPrimaryNameEmpty}>{children}</T>;
}
