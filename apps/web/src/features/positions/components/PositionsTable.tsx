"use client";

import { createColumnHelper, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { CabBadge, CabCoverageBadge, DataTable, DataTableValueCell } from "@/design-system";
import { CoverageCell } from "@/features/data-coverage/CoverageCell.component";
import { DecisionBadge } from "@/features/decision/DecisionBadge";
import {
  POSITIONS_SORTABLE_COLUMNS,
  positionsSortFromSorting,
  positionsSortingFromSort,
  type PositionCell,
  type PositionRowViewModel,
} from "@/features/positions/positions.mappers";
import { POSITIONS_COLUMN_KEYS, type PositionsTableColumnKey, type PositionsTableDensity } from "@/features/positions/positions.viewPrefs";
import type { PositionsSort } from "@/server/positions/positions.contract";

const columnHelper = createColumnHelper<PositionRowViewModel>();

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
  return <DataTableValueCell primary={cell.text} secondary={cell.secondary} tone={cell.tone} align={numeric ? "right" : "left"} />;
}

type PositionsTableProps = {
  rows: PositionRowViewModel[];
  loading?: boolean;
  hiddenColumns: PositionsTableColumnKey[];
  density: PositionsTableDensity;
  toolbar?: ReactNode;
  sort: PositionsSort;
  selectedKey: string | null;
  emptyState?: ReactNode;
  onSortChange: (sort: PositionsSort) => void;
  onSelectRow: (positionKey: string) => void;
};

export function PositionsTable({ rows, loading = false, hiddenColumns, density, toolbar, sort, selectedKey, emptyState, onSortChange, onSelectRow }: PositionsTableProps) {
  const { t } = useTranslation(["positions", "coverage"]);
  const sorting: SortingState = useMemo(() => positionsSortingFromSort(sort), [sort]);

  const columns = useMemo(() => {
    const hidden = new Set(hiddenColumns);
    const notApplicableTitle = t("positions:cell.notApplicableTitle");
    return POSITIONS_COLUMN_KEYS.filter((key) => !hidden.has(key)).map((key) => {
      if (key === "coverage") {
        // Accessor-backed so the header can sort; the server orders the merged set (FR-020, FR-022).
        return columnHelper.accessor((row) => row.position.coverageStatus, {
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
      if (key in POSITIONS_SORTABLE_COLUMNS) {
        return columnHelper.accessor((row) => row.cells[key].text, {
          id: key,
          header: () => t(`positions:columns.${key}`),
          enableSorting: true,
          cell: (info) => <CellView cell={info.row.original.cells[key]} numeric={NUMERIC.has(key)} notApplicableTitle={notApplicableTitle} />,
        });
      }
      return columnHelper.display({
        id: key,
        header: () => t(`positions:columns.${key}`),
        enableSorting: false,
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
      manualSorting
      density={density}
      toolbar={toolbar}
      onSortingChange={(updater) => {
        const next = positionsSortFromSorting(typeof updater === "function" ? updater(sorting) : updater);
        if (next) onSortChange(next);
      }}
      selectedRowId={selectedKey}
      onRowSelect={onSelectRow}
      emptyState={emptyState}
      loading={loading}
    />
  );
}
