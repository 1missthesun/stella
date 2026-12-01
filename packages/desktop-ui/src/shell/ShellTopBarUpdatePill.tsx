import { memo, useState } from "react";
import { ChevronDown, Download } from "@/ui/icons";
import { useLocale, useT } from "@/shared/i18n";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
  appSourceApi,
  formatPreparing,
  useAppSourceState,
  useAutoUpdate,
  usePreparing,
  versionOffer,
} from "@/features/app-source/app-source-store";
import { addOffer, useAppSourceAction } from "@/features/app-source/AppSourceCards";
import "./shell-topbar-update-pill.css";

/** The account's automatic-updates switch. Update itself has no choice of computers: it goes onto all of them. */
const UpdateMenu = () => {
  const t = useT();
  const auto = useAutoUpdate();
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="shell-topbar-update-pill__more"
          aria-label={t("shell.appSource.updateOptions")}
          title={t("shell.appSource.updateOptions")}
          data-testid="topbar-update-options"
        >
          <ChevronDown size={11} strokeWidth={2.2} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="shell-topbar-update-options"
        data-testid="topbar-update-options-menu"
      >
        <DropdownMenuCheckboxItem
          checked={auto.on}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={(checked) => auto.set(checked === true)}
          data-testid="topbar-auto-update"
        >
          {t("shell.appSource.autoUpdate.label")}
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** While the new version is got ready: what is happening and how far, the pill filling as it goes. */
const PreparingPill = ({ step, progress }: { step: "prepare" | "download"; progress: number }) => {
  const t = useT();
  const locale = useLocale();
  const label =
    step === "download"
      ? t("shell.appSource.downloadingUpdate")
      : t("shell.appSource.gettingUpdateReady");
  const percent = formatPreparing(progress, locale);
  const value = Math.min(99, Math.floor(progress * 100));
  return (
    <div
      className="shell-topbar-update-pill"
      data-state="preparing"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-valuetext={`${label} ${percent}`}
    >
      <span
        className="shell-topbar-update-pill__progress"
        style={{ width: `${Math.min(99, progress * 100)}%` }}
        aria-hidden
      />
      <span className="shell-topbar-update-pill__main">
        <Download
          className="shell-topbar-update-pill__icon"
          size={12}
          strokeWidth={2}
          aria-hidden
        />
        <span className="shell-topbar-update-pill__label">{label}</span>
        <span className="shell-topbar-update-pill__percent">{percent}</span>
      </span>
    </div>
  );
};

export const ShellTopBarUpdatePill = memo(function ShellTopBarUpdatePill() {
  const t = useT();
  const state = useAppSourceState();
  const { pending, run } = useAppSourceAction();
  const offer = state ? versionOffer(state) : null;
  const preparing = usePreparing(state);
  if (state && !offer && preparing) {
    return <PreparingPill step={preparing.step} progress={preparing.progress} />;
  }
  if (!state || !offer) return null;
  const updating =
    offer.adding ||
    pending === offer.key ||
    state.merging !== undefined;
  const label = updating
    ? state.heldForRecording
      ? t("shell.appSource.afterRecording")
      : state.heldForReply
        ? t("shell.appSource.afterReply")
        : t("shell.appSource.updating")
    : t("shell.appSource.update");
  const blocked = updating || state.busy || pending !== null;
  const menu = appSourceApi() !== null;

  return (
    <div
      className="shell-topbar-update-pill"
      data-state={updating ? "updating" : "ready"}
      data-update-transition={updating ? "live" : undefined}
      data-split={menu ? "" : undefined}
    >
      <button
        type="button"
        className="shell-topbar-update-pill__main"
        onClick={() => void run(offer.key, () => addOffer(offer))}
        disabled={blocked}
        aria-label={label}
        title={t("shell.appSource.updateAvailable")}
        data-testid="topbar-update-pill"
      >
        <Download
          className="shell-topbar-update-pill__icon"
          size={12}
          strokeWidth={2}
          aria-hidden
        />
        <span className="shell-topbar-update-pill__label">{label}</span>
      </button>
      {menu ? <UpdateMenu /> : null}
    </div>
  );
});
