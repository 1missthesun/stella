import { Press, Select, T } from "../kit/compat";
import { useUsage, type UsageLayout } from "./usage.styles";
import { memo, useMemo } from "react";
import type { LocalModelUsageRecord } from "@stella/contracts/local-chat";
import { useT } from "@/shared/i18n";
import { executionLabel, type UsageRange } from "@/app/usage/usage-data";
import { threadLabel } from "@/app/usage/format";

const ALL = "__all__";
const RANGE_OPTIONS = [
  { value: "24h", labelKey: "app.usage.filters.range.24h" },
  { value: "7d", labelKey: "app.usage.filters.range.7d" },
  { value: "30d", labelKey: "app.usage.filters.range.30d" },
  { value: "all", labelKey: "app.usage.filters.range.all" },
] satisfies Array<{ value: UsageRange; labelKey: string }>;

export type UsageSearchPatch = {
  range?: UsageRange;
  conversation?: string | undefined;
  thread?: string | undefined;
  agent?: string | undefined;
  model?: string | undefined;
};

type UsageFiltersBarProps = {
  layout: UsageLayout;
  range: UsageRange;
  conversation?: string | undefined;
  thread?: string | undefined;
  agent?: string | undefined;
  model?: string | undefined;
  records: LocalModelUsageRecord[];
  onSearchChange: (patch: UsageSearchPatch) => void;
};

export const UsageFiltersBar = memo(function UsageFiltersBar({
  layout,
  range,
  conversation,
  thread,
  agent,
  model,
  records,
  onSearchChange,
}: UsageFiltersBarProps) {
  const s = useUsage();
  const t = useT();
  const indexed = useMemo(() => {
    const convById = new Map<string, string>();
    const agentSet = new Set<string>();
    const modelSet = new Set<string>();
    const threadToConversation = new Map<string, string>();
    const allThreads = new Map<string, LocalModelUsageRecord>();
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      convById.set(record.conversationId, record.conversationTitle);
      agentSet.add(record.agentType);
      modelSet.add(record.model);
      if (!allThreads.has(record.threadId)) {
        allThreads.set(record.threadId, record);
        threadToConversation.set(record.threadId, record.conversationId);
      }
    }
    return {
      conversationOptions: [
        { value: ALL, label: t("app.usage.filters.allConversations") },
        ...[...convById.entries()]
          .sort((a, b) => a[1].localeCompare(b[1]))
          .map(([value, label]) => ({ value, label })),
      ],
      agentOptions: [
        { value: ALL, label: t("app.usage.filters.allAgentTypes") },
        ...[...agentSet].sort().map((value) => ({ value, label: value })),
      ],
      modelOptions: [
        { value: ALL, label: t("app.usage.filters.allModels") },
        ...[...modelSet].sort().map((value) => ({ value, label: value })),
      ],
      allThreads,
      threadToConversation,
    };
  }, [records, t]);

  const { conversationOptions, agentOptions, modelOptions, allThreads, threadToConversation } = indexed;

  const threadOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: ALL, label: t("app.usage.filters.allThreads") },
    ];
    for (const record of allThreads.values()) {
      if (conversation && record.conversationId !== conversation) continue;
      options.push({
        value: record.threadId,
        label: `${executionLabel(record)} · ${threadLabel(record)}`,
      });
    }
    return options;
  }, [allThreads, conversation, t]);

  const cols = layout.narrow ? 1 : layout.wide ? 4 : 2;
  const trigger = { h: s.usageFilterTrigger.h as number, fill: s.usageFilterTrigger.fill as string, border: s.usageFilterTrigger.border as string, size: s.usageFilterTrigger.size as number };
  const selects = [
    <Select key="conversation" trigger={trigger} value={conversation ?? ALL} onValueChange={(value) => onSearchChange({ conversation: value === ALL ? undefined : value, thread: undefined })} options={conversationOptions} aria-label={t("app.usage.filters.conversation")} />,
    <Select
      key="thread"
      trigger={trigger}
      value={thread ?? ALL}
      onValueChange={(value) => {
        const convId = value === ALL ? undefined : threadToConversation.get(value);
        onSearchChange({ thread: value === ALL ? undefined : value, ...(convId ? { conversation: convId } : {}) });
      }}
      options={threadOptions}
      aria-label={t("app.usage.filters.thread")}
    />,
    <Select key="agent" trigger={trigger} value={agent ?? ALL} onValueChange={(value) => onSearchChange({ agent: value === ALL ? undefined : value })} options={agentOptions} aria-label={t("app.usage.filters.agentType")} />,
    <Select key="model" trigger={trigger} value={model ?? ALL} onValueChange={(value) => onSearchChange({ model: value === ALL ? undefined : value })} options={modelOptions} aria-label={t("app.usage.filters.model")} />,
  ];

  return (
    <col {...s.usageFiltersWrap} label={t("app.usage.filters.label")}>
      <row {...s.usageRangePicker} role="radiogroup" label={t("app.usage.filters.timeRange")}>
        {RANGE_OPTIONS.map((option) => {
          const active = range === option.value;
          return (
            <Press key={option.value} {...s.usageRangeItem} {...(active ? s.usageRangeItemActive : null)} role="radio" checked={active} onPress={() => onSearchChange({ range: option.value })}>
              <T size={s.usageRangeItem.size} weight={s.usageRangeItem.weight} em={s.usageRangeItem.em}>{t(option.labelKey)}</T>
              <box {...s.usageRangeDot} opacity={active ? 1 : 0} scale={active ? 1 : 0} />
            </Press>
          );
        })}
      </row>
      {records.length > 0 ? (
        <box {...s.usageFilters} columns={cols}>
          {selects.map((select, index) => (
            <col key={select.key ?? index} minW={0}>
              {select}
            </col>
          ))}
        </box>
      ) : null}
    </col>
  );
});
