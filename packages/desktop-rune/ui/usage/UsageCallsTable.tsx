import { Button } from "../kit";
import { Press, T, tx, useTextBase } from "../kit/compat";
import { useUsage } from "./usage.styles";
import { memo, useMemo, useState, type ReactNode } from "react";
import type { LocalModelUsageRecord } from "@stella/contracts/local-chat";
import { useLocale, useT } from "@/shared/i18n";
import { executionLabel } from "@/app/usage/usage-data";
import { formatCallTime, formatCost, formatTokens, getCachedNumberFormat } from "@/app/usage/format";
import { UsageCellText, UsagePanel, UsageTable, type UsageColumn } from "./UsageTable";

const INITIAL_CALLS = 100;
const MAX_VISIBLE_CALLS = 500;
const VISIBLE_SLICE_IDS = new WeakMap<readonly LocalModelUsageRecord[], number>();
let nextVisibleSliceId = 1;
const sliceIdFor = (slice: readonly LocalModelUsageRecord[]): number => {
  let id = VISIBLE_SLICE_IDS.get(slice);
  if (id === undefined) {
    id = nextVisibleSliceId++;
    VISIBLE_SLICE_IDS.set(slice, id);
  }
  return id;
};

type UsageCallsTableProps = {
  records: LocalModelUsageRecord[];
  onSelectThread: (conversationId: string, threadId: string) => void;
};

export const UsageCallsTable = memo(function UsageCallsTable({ records, onSelectThread }: UsageCallsTableProps) {
  const s = useUsage();
  const t = useT();
  const locale = useLocale();
  const lh = useTextBase().lh;
  const [prevRecords, setPrevRecords] = useState(records);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_CALLS);
  if (prevRecords !== records) {
    setPrevRecords(records);
    if (visibleLimit !== INITIAL_CALLS) setVisibleLimit(INITIAL_CALLS);
  }
  const effectiveLimit = prevRecords !== records ? INITIAL_CALLS : visibleLimit;
  const cappedTotal = Math.min(records.length, MAX_VISIBLE_CALLS);
  const visible = useMemo(() => records.slice(0, effectiveLimit), [records, effectiveLimit]);
  const size = (style: { size?: unknown }) => style.size as number;
  const rowContentH =
    size(s.usageCallProvider) * lh + (s.usageCallProvider.mb as number) + size(s.usageCallModel) * lh + (s.usageCallApi.mt as number) + size(s.usageCallApi) * lh;

  const columns = useMemo<UsageColumn[]>(() => {
    const timeCells: ReactNode[] = new Array(visible.length);
    const execCells: ReactNode[] = new Array(visible.length);
    const modelCells: ReactNode[] = new Array(visible.length);
    const inputCells: ReactNode[] = new Array(visible.length);
    const cacheCells: ReactNode[] = new Array(visible.length);
    const outputCells: ReactNode[] = new Array(visible.length);
    const reasoningCells: ReactNode[] = new Array(visible.length);
    const costCells: ReactNode[] = new Array(visible.length);
    const stopCells: ReactNode[] = new Array(visible.length);
    const execText = tx(s.usageTableCell, s.usageCallThread);

    for (let i = 0; i < visible.length; i++) {
      const record = visible[i];
      const isFailed = record.stopReason === "error" || record.stopReason === "aborted";
      timeCells[i] = (
        <UsageCellText title={new Date(record.timestamp).toISOString()}>
          {formatCallTime(record.timestamp)}
        </UsageCellText>
      );
      execCells[i] = (
        <Press {...s.usageCallThread} text={execText} title={record.threadId} onPress={() => onSelectThread(record.conversationId, record.threadId)}>
          {`${executionLabel(record)} · ${record.agentType}`}
        </Press>
      );
      modelCells[i] = (
        <col align="start">
          <T {...s.usageCallProvider}>{record.provider}</T>
          <T {...s.usageCallModel}>{record.responseModel || record.model}</T>
          <T {...s.usageCallApi}>{record.api}</T>
        </col>
      );
      inputCells[i] = <UsageCellText>{formatTokens(record.inputTokens)}</UsageCellText>;
      cacheCells[i] = <UsageCellText>{`${formatTokens(record.cacheReadTokens)} / ${formatTokens(record.cacheWriteTokens)}`}</UsageCellText>;
      outputCells[i] = <UsageCellText>{formatTokens(record.outputTokens)}</UsageCellText>;
      reasoningCells[i] = <UsageCellText>{formatTokens(record.reasoningTokens)}</UsageCellText>;
      costCells[i] = (
        <UsageCellText
          title={t("app.usage.calls.costBreakdown", {
            input: formatCost(record.inputCostUsd),
            cacheRead: formatCost(record.cacheReadCostUsd),
            cacheWrite: formatCost(record.cacheWriteCostUsd),
            output: formatCost(record.outputCostUsd),
          })}
        >
          {formatCost(record.totalCostUsd)}
        </UsageCellText>
      );
      stopCells[i] = (
        <UsageCellText title={record.errorMessage} {...(isFailed ? s.usageCallStopFailed : null)}>
          {record.stopReason}
        </UsageCellText>
      );
    }

    return [
      { head: t("app.usage.calls.columns.time"), cells: timeCells },
      { head: t("app.usage.calls.columns.execution"), cells: execCells },
      { head: t("app.usage.calls.columns.providerModel"), cells: modelCells },
      { head: t("app.usage.calls.columns.input"), end: true, cells: inputCells },
      { head: t("app.usage.calls.columns.cache"), end: true, cells: cacheCells },
      { head: t("app.usage.calls.columns.output"), end: true, cells: outputCells },
      { head: t("app.usage.calls.columns.reasoning"), end: true, cells: reasoningCells },
      { head: t("app.usage.calls.columns.cost"), end: true, cells: costCells },
      { head: t("app.usage.calls.columns.stop"), end: true, cells: stopCells },
    ];
  }, [onSelectThread, s, t, visible]);

  const measureKey = `${locale}|${sliceIdFor(visible)}`;

  return (
    <UsagePanel title={t("app.usage.calls.title")} description={t("app.usage.calls.description")}>
      <UsageTable
        measureKey={measureKey}
        rows={visible.length}
        rowContentH={rowContentH}
        columns={columns}
      />
      {visible.length < cappedTotal ? (
        <row {...s.usageTableMore}>
          <Button variant="ghost" size="sm" onPress={() => setVisibleLimit(MAX_VISIBLE_CALLS)}>
            {`${t("settings.nav.more")} (${cappedTotal - visible.length})`}
          </Button>
        </row>
      ) : null}
      {records.length > MAX_VISIBLE_CALLS ? (
        <T {...s.usageTableNote}>
          {t("app.usage.calls.truncatedNote", {
            count: getCachedNumberFormat(locale, "usage:int", {}).format(records.length),
          })}
        </T>
      ) : null}
    </UsagePanel>
  );
});
