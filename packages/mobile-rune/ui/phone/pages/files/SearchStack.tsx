import { useState } from "react";
import { useT } from "@/shared/i18n";
import { Icon } from "../../../../../desktop-rune/ui/kit";
import { alpha, useTokens } from "../../../../../desktop-rune/ui/theme";
import { AdaptiveGlass, chromeGlass, GlassSheen, useGlassBackdrop } from "../../../../../desktop-rune/ui/shell/glass";
import { phoneMenu, type PhoneMenuItem } from "../../ask";
import { glyph } from "../../icons";
import { rt, useRn } from "../../rn";
import type { SortOrder, SourceFilter } from "./model";

// packages/mobile FilesPage's bottom stack: the glass search field and the round filter button
// beside it, riding up with the keyboard (KeyboardStickyView). The button opens the source filter
// and sort order as one menu: iOS's own Liquid Glass button menu, as the RN app's NativeMenu is.

const SEARCH_HEIGHT = 48;
export const SEARCH_STACK_HEIGHT = SEARCH_HEIGHT;
const BUTTON_ID = "phone-files-filter";

type Choice = PhoneMenuItem & { onPress: () => void };

const SEARCH_LOOK = rt(16, 500, -0.2);

function FilterButton({ open, narrowed, onPress }: { open: boolean; narrowed: boolean; onPress: () => void }) {
  const t = useTokens();
  const tr = useT();
  const m = chromeGlass(t).controls;
  return (
    <box id={BUTTON_ID} role="button" label={tr("mobile.activityHub.files.filterLabel")} expanded={open} focusable w={SEARCH_HEIGHT} h={SEARCH_HEIGHT} radius={SEARCH_HEIGHT / 2} center fx={m.fx} fill={m.fill} border={m.border} onBackdrop={useGlassBackdrop()} pressScale={0.92} onPress={onPress}>
      <GlassSheen radius={SEARCH_HEIGHT / 2} />
      <Icon icon={glyph("filter")} size={18} color={narrowed ? t.c.primary : t.c.textStrong} />
    </box>
  );
}

export function SearchStack({
  active,
  bottom,
  query,
  onQuery,
  sources,
  source,
  onSource,
  sort,
  onSort,
  sourceLabel,
}: {
  active: boolean;
  bottom: number;
  query: string;
  onQuery: (next: string) => void;
  sources: readonly Exclude<SourceFilter, "all">[];
  source: SourceFilter;
  onSource: (next: SourceFilter) => void;
  sort: SortOrder;
  onSort: (next: SortOrder) => void;
  sourceLabel: (source: SourceFilter) => string;
}) {
  const t = useTokens();
  const c = useRn();
  const tr = useT();
  const [menuOpen, setMenuOpen] = useState(false);
  const glass = chromeGlass(t);
  const narrowed = source !== "all" || sort !== "newest";
  const choices: Choice[] = [
    { id: "all", label: sourceLabel("all"), selected: source === "all", onPress: () => onSource("all") },
    ...sources.map((s): Choice => ({ id: s, label: sourceLabel(s), selected: source === s, icon: s === "cloud" ? "cloud" : "desktopcomputer", onPress: () => onSource(s) })),
    { id: "newest", label: tr("mobile.activityHub.files.sortNewest"), selected: sort === "newest", separatorBefore: true, onPress: () => onSort("newest") },
    { id: "oldest", label: tr("mobile.activityHub.files.sortOldest"), selected: sort === "oldest", onPress: () => onSort("oldest") },
    { id: "name", label: tr("mobile.activityHub.files.sortName"), selected: sort === "name", onPress: () => onSort("name") },
  ];
  const openFilter = () => {
    setMenuOpen(true);
    void phoneMenu(BUTTON_ID, choices, tr("mobile.common.cancel"))
      .then((picked) => choices.find((choice) => choice.id === picked)?.onPress())
      .finally(() => setMenuOpen(false));
  };
  return (
    <row id="phone-files-search-stack" absolute={{ left: 24, right: 24, bottom: bottom + 4 }} h={SEARCH_HEIGHT} gap={10} align="center" keyboard={{ lift: bottom }}>
      <row id="phone-files-search" grow={1} minW={0} h={SEARCH_HEIGHT} px={16} gap={10} align="center" radius={SEARCH_HEIGHT / 2} fx={glass.composer.fx} fill={glass.composer.fill} border={glass.composer.border}>
        <Icon icon={glyph("search")} size={16} color={c.textMuted} />
        {/* The phone's fields are native views laid over the page; one on a tab in the background would show through, so it is there only while Files is. */}
        {active ? (
          <input id="phone-files-search-input" grow={1} minW={0} h={SEARCH_HEIGHT} value={query} placeholder={tr("mobile.activityHub.files.searchPlaceholder")} placeholderColor={alpha(c.textMuted, 0.8)} label={tr("mobile.activityHub.files.searchPlaceholder")} {...SEARCH_LOOK} color={c.text} caretColor={c.accent} onInput={onQuery} />
        ) : (
          <text grow={1} minW={0} {...SEARCH_LOOK} color={query ? c.text : alpha(c.textMuted, 0.8)} maxLines={1}>
            {query || tr("mobile.activityHub.files.searchPlaceholder")}
          </text>
        )}
        {query.length > 0 ? (
          <box id="phone-files-search-clear" role="button" label={tr("mobile.activityHub.search.clear")} focusable w={28} h={28} mr={-7} center pressScale={0.9} onPress={() => onQuery("")}>
            <Icon icon={glyph("xmark")} size={14} color={c.textMuted} />
          </box>
        ) : null}
      </row>
      <AdaptiveGlass>
        <FilterButton open={menuOpen} narrowed={narrowed} onPress={openFilter} />
      </AdaptiveGlass>
    </row>
  );
}
