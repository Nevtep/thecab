"use client";

import { createColumnHelper, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { useMemo, useState } from "react";

import {
  CabCoverageBadge,
  DataTable,
  DataTablePercentCell,
  DataTableStackedCell,
  DataTableStatusCell,
  DataTableValueCell,
} from "@/design-system";

import { CoverageCell } from "@/features/data-coverage/CoverageCell.component";
import type { PoolsListViewModel } from "@/features/pools/pools.types";


type PoolRow = PoolsListViewModel["items"][number];

const columnHelper = createColumnHelper<PoolRow>();

function toneForStatus(status: PoolsListViewModel["items"][number]["status"]) {
  switch (status) {
    case "active":
      return "success" as const;
    case "inactive":
      return "warning" as const;
    case "closed":
      return "neutral" as const;
    default:
      return "info" as const;
  }
}

function toneForReturn(value: number | null) {
  if (value === null) {
    return "neutral" as const;
  }

  if (value > 0) {
    return "positive" as const;
  }

  if (value < 0) {
    return "negative" as const;
  }

  return "neutral" as const;
}

type PoolsTableProps = {
  items: PoolsListViewModel["items"];
  selectedPoolId?: string | null;
  labels: {
    pool: string;
    value: string;
    valueAsOf: (value: string) => string;
    idleValue: (value: string) => string;
    idleValueAsOf: (value: string, date: string) => string;
    averageCapital: string;
    portfolioShare: string;
    rewards: string;
    apr: string;
    status: string;
    coverage: string;
    latestActivity: string;
    inRange: string;
    outOfRange: string;
    unknown: string;
    estimatedMetrics: string;
  };
  getCoverageLabel: (coverageStatus: string) => string;
  getStatusLabel: (pool: { status: string; isInRange: boolean | null }) => string;
  onSelect: (poolId: string) => void;
};

/** The idle balance carries its own date: it is read apart from the positions' value. */
function idleLabel(row: PoolsListViewModel["items"][number], labels: PoolsTableProps["labels"]) {
  return row.formattedIdleValueAsOf
    ? labels.idleValueAsOf(row.formattedIdleValueUsd!, row.formattedIdleValueAsOf)
    : labels.idleValue(row.formattedIdleValueUsd!);
}

export function PoolsTable(input: PoolsTableProps) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "value", desc: true }]);
  const columns = useMemo(
    () => [
      columnHelper.accessor("label", {
        id: "pool",
        header: () => input.labels.pool,
        cell: ({ getValue, row }) => {
          const pair = row.original.tokenSymbols.length >= 2
            ? `${row.original.tokenSymbols[0]} / ${row.original.tokenSymbols[1]}`
            : null;
          const subtitle = [row.original.formattedProtocol, pair, row.original.feeTierLabel].filter(Boolean).join(" • ");
          return (
            <DataTableStackedCell
              title={getValue()}
              subtitle={subtitle.length > 0 ? subtitle : undefined}
              align="left"
            />
          );
        },
      }),
      columnHelper.accessor("currentAttributedValueUsd", {
        id: "value",
        header: () => input.labels.value,
        meta: { numeric: true },
        cell: ({ row }) => row.original.status === "closed" ? (
          <DataTableValueCell
            primary={row.original.formattedAverageCapitalUsd ?? input.labels.unknown}
            secondary={row.original.formattedIdleValueUsd
              ? `${input.labels.averageCapital} · ${idleLabel(row.original, input.labels)}`
              : input.labels.averageCapital}
          />
        ) : (
          <DataTableValueCell
            primary={row.original.formattedCurrentAttributedValueUsd}
            secondary={[
              row.original.formattedCapitalInvestedUsd,
              row.original.formattedValueAsOf ? input.labels.valueAsOf(row.original.formattedValueAsOf) : null,
              row.original.formattedIdleValueUsd ? idleLabel(row.original, input.labels) : null,
            ].filter(Boolean).join(" · ")}
          />
        ),
      }),
      columnHelper.accessor("currentAttributedValueUsd", {
        id: "portfolioShare",
        header: () => input.labels.portfolioShare,
        meta: { numeric: true },
        cell: ({ row }) => <DataTablePercentCell value={row.original.formattedPortfolioSharePct} />,
      }),
      columnHelper.accessor("totalRewardsUsd", {
        id: "rewards",
        header: () => input.labels.rewards,
        meta: { numeric: true },
        cell: ({ row }) => <DataTableValueCell primary={row.original.formattedTotalRewardsUsd} />,
      }),
      columnHelper.accessor("annualizedReturnPct", {
        id: "apr",
        header: () => input.labels.apr,
        meta: { numeric: true },
        sortingFn: (left, right) => {
          const leftValue = left.original.annualizedReturnPct ?? Number.NEGATIVE_INFINITY;
          const rightValue = right.original.annualizedReturnPct ?? Number.NEGATIVE_INFINITY;

          return leftValue - rightValue;
        },
        cell: ({ row }) => (
          <DataTablePercentCell
            value={row.original.formattedAnnualizedReturnPct ?? input.labels.unknown}
            tone={toneForReturn(row.original.annualizedReturnPct)}
          />
        ),
      }),
      columnHelper.display({
        id: "status",
        header: () => input.labels.status,
        cell: ({ row }) => (
          <DataTableStatusCell
            tone={toneForStatus(row.original.status)}
            label={input.getStatusLabel(row.original)}
          />
        ),
      }),
      columnHelper.display({
        id: "coverage",
        header: () => input.labels.coverage,
        cell: ({ row }) => (
          <CoverageCell reasonCodes={row.original.coverageReasonCodes}>
            <CabCoverageBadge
              state={row.original.coverageStatus}
              label={input.getCoverageLabel(row.original.coverageStatus)}
            />
          </CoverageCell>
        ),
      }),
      columnHelper.accessor("latestActivityAt", {
        id: "latestActivity",
        header: () => input.labels.latestActivity,
        sortingFn: (left, right) => {
          const leftValue = left.original.latestActivityAt ? Date.parse(left.original.latestActivityAt) : 0;
          const rightValue = right.original.latestActivityAt ? Date.parse(right.original.latestActivityAt) : 0;

          return leftValue - rightValue;
        },
        cell: ({ row }) => (
          <DataTableStackedCell
            title={row.original.formattedLatestActivityAt ?? input.labels.unknown}
            subtitle={row.original.metricsEstimated ? input.labels.estimatedMetrics : undefined}
            align="left"
          />
        ),
      }),
    ],
    [input],
  );

  return (
    <DataTable
      columns={columns as ColumnDef<PoolRow, unknown>[]}
      data={input.items}
      rowKey={(row) => row.poolId}
      selectedRowId={input.selectedPoolId}
      onRowSelect={input.onSelect}
      sorting={sorting}
      onSortingChange={setSorting}
      stickyHeader
    />
  );
}
