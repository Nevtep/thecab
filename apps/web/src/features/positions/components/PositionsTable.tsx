"use client";

import { createColumnHelper, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { CabBadge, CabCoverageBadge, DataTable, DataTablePercentCell, DataTableValueCell } from "@/design-system";
import { CoverageCell } from "@/features/data-coverage/CoverageCell.component";
import { DecisionBadge } from "@/features/decision/DecisionBadge";
import type { PositionCell, PositionRowViewModel } from "@/features/positions/positions.mappers";
import { POSITIONS_COLUMN_KEYS, type PositionsTableColumnKey } from "@/features/positions/positions.viewPrefs";
import type { PositionsSort } from "@/server/positions/positions.contract";

const columnHelper = createColumnHelper<PositionRowViewModel>();

/** Columns sortable from their header, with their named sort (FR-020). */
const SORT_COLUMNS: Partial<Record<PositionsTableColumnKey, "opened" | "value" | "return" | "coverage">> = {
  opened: "opened",
  value: "value",
  totalReturn: "return",
  coverage: "coverage",
};

const NUMERIC = new Set<PositionsTableColumnKey>([
  "netCapital", "value", "rangeShare", "rewards", "impermanentLoss", "differenceVsHolding",
  "realizedPnl", "unrealizedPnl", "totalReturn", "estimatedApr", "aeroBreakEven",
]);

function confidenceTone(confidence: string) {
  if (confidence === "high") return "success" as const;
  if (confidence === "medium") return "info" as const;
  if (confidence === "degraded" || confidence === "low") return "warning" as const;
  return "neutral" as const;
}

function CellView({ cell, numeric, notApplicableTitle }: { cell: PositionCell; numeric: boolean; notApplicableTitle: string }) {
  if (cell.kind === "not_applicable") {
    return <span title={notApplicableTitle}><CabBadge tone="neutral" size="sm" variant="status">{cell.text}</CabBadge></span>;
  }
  if (cell.kind === "unavailable") {
    return <span title={cell.reasons.join("; ") || undefined}>{cell.text}</span>;
  }
  if (cell.tone && numeric) return <DataTablePercentCell value={cell.text} tone={cell.tone} />;
  return numeric
    ? <DataTableValueCell primary={cell.text} secondary={cell.secondary} />
    : <DataTableValueCell primary={cell.text} secondary={cell.secondary} align="left" />;
}

type PositionsTableProps = {
  rows: PositionRowViewModel[];
  loading?: boolean;
  hiddenColumns: PositionsTableColumnKey[];
  sort: PositionsSort;
  selectedKey: string | null;
  emptyState?: ReactNode;
  onSortChange: (sort: PositionsSort) => void;
  onSelectRow: (positionKey: string) => void;
};

export function PositionsTable({ rows, loading = false, hiddenColumns, sort, selectedKey, emptyState, onSortChange, onSelectRow }: PositionsTableProps) {
  const { t } = useTranslation(["positions", "coverage"]);
  const [sortField, direction] = sort.split("_") as [string, "asc" | "desc"];
  const sortedColumn = Object.entries(SORT_COLUMNS).find(([, field]) => field === sortField)?.[0];
  const sorting: SortingState = useMemo(
    () => (sortedColumn ? [{ id: sortedColumn, desc: direction === "desc" }] : []),
    [direction, sortedColumn],
  );

  const columns = useMemo(() => {
    const hidden = new Set(hiddenColumns);
    const notApplicableTitle = t("positions:cell.notApplicableTitle");
    return POSITIONS_COLUMN_KEYS.filter((key) => !hidden.has(key)).map((key) => {
      if (key === "coverage") {
        return columnHelper.display({
          id: key,
          header: () => t("positions:columns.coverage"),
          enableSorting: true,
          cell: (info) => (
            <CoverageCell reasonCodes={info.row.original.position.coverageReasonCodes}>
              <CabCoverageBadge state={info.row.original.position.coverageStatus} label={t(`coverage:level.${info.row.original.position.coverageStatus}`)} />
            </CoverageCell>
          ),
        });
      }
      if (key === "confidence") {
        return columnHelper.display({
          id: key,
          header: () => t("positions:columns.confidence"),
          enableSorting: false,
          cell: (info) => (
            <CabBadge tone={confidenceTone(info.row.original.position.confidence)}>
              {t(`coverage:confidence.${info.row.original.position.confidence}`)}
            </CabBadge>
          ),
        });
      }
      if (key === "statusBadge") {
        return columnHelper.display({
          id: key,
          header: () => t("positions:columns.statusBadge"),
          enableSorting: false,
          // Spec 020 FR-012 badge, computed and worded by spec 020 (FR-008b).
          cell: (info) => (info.row.original.statusBadgeDepositId
            ? <DecisionBadge depositId={info.row.original.statusBadgeDepositId} />
            : <CellView cell={info.row.original.cells.statusBadge} numeric={false} notApplicableTitle={notApplicableTitle} />),
        });
      }
      return columnHelper.display({
        id: key,
        header: () => t(`positions:columns.${key}`),
        enableSorting: key in SORT_COLUMNS,
        cell: (info) => <CellView cell={info.row.original.cells[key]} numeric={NUMERIC.has(key)} notApplicableTitle={notApplicableTitle} />,
      });
    }) as Array<ColumnDef<PositionRowViewModel, unknown>>;
  }, [hiddenColumns, t]);

  return (
    <DataTable
      data={rows}
      columns={columns}
      rowKey={(row) => row.positionKey}
      sorting={sorting}
      onSortingChange={(updater) => {
        const next = typeof updater === "function" ? updater(sorting) : updater;
        const first = next[0];
        const field = first ? SORT_COLUMNS[first.id as PositionsTableColumnKey] : undefined;
        if (!first || !field) return;
        onSortChange(`${field}_${first.desc ? "desc" : "asc"}` as PositionsSort);
      }}
      selectedRowId={selectedKey}
      onRowSelect={onSelectRow}
      emptyState={emptyState}
      loading={loading}
    />
  );
}
