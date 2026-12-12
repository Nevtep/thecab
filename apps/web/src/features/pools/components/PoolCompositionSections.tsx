"use client";

import { createColumnHelper, type ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  CabBadge,
  DataTable,
  DataTablePercentCell,
  DataTableStackedCell,
  DataTableStatusCell,
  DataTableValueCell,
} from "@/design-system";
import type { PoolDetailViewModel } from "@/features/pools/pools.types";
import { RebalanceButton } from "@/features/rebalance/RebalanceButton";

import styles from "@/features/pools/components/PoolsTable.module.css";

type Composition = PoolDetailViewModel["composition"];
type CompositionRow = Composition["manualDeposits"][number] | Composition["automatedStrategies"][number];

const compositionColumnHelper = createColumnHelper<CompositionRow>();

type CompositionLabels = {
  manualDeposits: string;
  automatedStrategies: string;
  unavailable: string;
  columns: { id: string; type: string; range: string; staking: string; underlying: string; apr: string };
  typeManual: string;
  typeAutomated: string;
  staked: string;
  unstaked: string;
  closed: string;
  managedAutomatically: string;
  inRange: string;
  outOfRange: string;
  rangeUnknown: string;
};

function toneForRangeState(state: CompositionRow["rangeState"]) {
  switch (state) {
    case "active":
      return "success" as const;
    case "inactive":
      return "warning" as const;
    case "managed":
      return "info" as const;
    default:
      return "neutral" as const;
  }
}

function toneForStakingState(state: CompositionRow["stakingState"]) {
  switch (state) {
    case "staked":
      return "success" as const;
    case "unstaked":
      return "warning" as const;
    case "closed":
      return "neutral" as const;
    default:
      return "neutral" as const;
  }
}

function getTypeLabel(type: CompositionRow["type"], labels: CompositionLabels) {
  return type === "manual" ? labels.typeManual : labels.typeAutomated;
}

function getRangeLabel(state: CompositionRow["rangeState"], labels: CompositionLabels) {
  switch (state) {
    case "active":
      return labels.inRange;
    case "inactive":
      return labels.outOfRange;
    case "managed":
      return labels.managedAutomatically;
    default:
      return labels.rangeUnknown;
  }
}

function getStakingLabel(state: CompositionRow["stakingState"], labels: CompositionLabels) {
  switch (state) {
    case "staked":
      return labels.staked;
    case "unstaked":
      return labels.unstaked;
    case "closed":
      return labels.closed;
    default:
      return labels.unavailable;
  }
}

function CompositionSection(input: {
  title: string;
  rows: CompositionRow[];
  labels: CompositionLabels;
}) {
  const columns = useMemo<Array<ColumnDef<CompositionRow, unknown>>>(() => [
    compositionColumnHelper.display({
      id: "id",
      header: () => input.labels.columns.id,
      cell: ({ row }) => (
        <DataTableStackedCell
          title={row.original.idLabel}
          subtitle={row.original.idMeta ?? undefined}
          align="left"
        />
      ),
    }),
    compositionColumnHelper.display({
      id: "type",
      header: () => input.labels.columns.type,
      cell: ({ row }) => (
        <CabBadge tone={row.original.type === "manual" ? "neutral" : "info"} size="sm">
          {getTypeLabel(row.original.type, input.labels)}
        </CabBadge>
      ),
    }),
    compositionColumnHelper.display({
      id: "range",
      header: () => input.labels.columns.range,
      cell: ({ row }) => (
        <DataTableValueCell
          primary={
            <CabBadge tone={toneForRangeState(row.original.rangeState)} size="sm">
              {getRangeLabel(row.original.rangeState, input.labels)}
            </CabBadge>
          }
          secondary={row.original.rangeDetail ?? undefined}
          align="left"
        />
      ),
    }),
    compositionColumnHelper.display({
      id: "staking",
      header: () => input.labels.columns.staking,
      cell: ({ row }) => (
        <DataTableStatusCell
          tone={toneForStakingState(row.original.stakingState)}
          label={getStakingLabel(row.original.stakingState, input.labels)}
        />
      ),
    }),
    compositionColumnHelper.display({
      id: "underlying",
      header: () => input.labels.columns.underlying,
      cell: ({ row }) => (
        <DataTableValueCell primary={row.original.underlyingLabel ?? input.labels.unavailable} align="left" />
      ),
    }),
    compositionColumnHelper.display({
      id: "apr",
      header: () => input.labels.columns.apr,
      meta: { numeric: true },
      cell: ({ row }) => (
        <DataTablePercentCell
          value={row.original.aprLabel ?? input.labels.unavailable}
          tone="neutral"
        />
      ),
    }),
    compositionColumnHelper.display({
      id: "actions",
      header: () => null,
      cell: ({ row }) => (row.original.rebalance ? <RebalanceButton position={row.original.rebalance} /> : null),
    }),
  ], [input.labels]);

  if (input.rows.length === 0) {
    return null;
  }

  return (
    <section className={styles.compositionSection}>
      <div className={styles.compositionSectionTitle}>{input.title}</div>
      <DataTable
        columns={columns}
        data={input.rows}
        rowKey={(row) => row.rowId}
        surface="embedded"
        stickyHeader={false}
      />
    </section>
  );
}

/**
 * Manual deposits and automated strategies of one pool. They used to open inline under the pool row; they now live in
 * the pool's detail sheet (spec 023), unchanged.
 */
export function PoolCompositionSections({ composition }: { composition: Composition }) {
  const { t } = useTranslation("pools");
  const labels: CompositionLabels = {
    manualDeposits: t("composition.manualDeposits"),
    automatedStrategies: t("composition.automatedStrategies"),
    unavailable: t("composition.unavailable"),
    columns: {
      id: t("composition.columns.id"),
      type: t("composition.columns.type"),
      range: t("composition.columns.range"),
      staking: t("composition.columns.staking"),
      underlying: t("composition.columns.underlying"),
      apr: t("composition.columns.apr"),
    },
    typeManual: t("composition.typeManual"),
    typeAutomated: t("composition.typeAutomated"),
    staked: t("composition.staked"),
    unstaked: t("composition.unstaked"),
    closed: t("composition.closed"),
    managedAutomatically: t("composition.managedAutomatically"),
    inRange: t("composition.inRange"),
    outOfRange: t("composition.outOfRange"),
    rangeUnknown: t("composition.rangeUnknown"),
  };
  if (composition.manualDeposits.length === 0 && composition.automatedStrategies.length === 0) return null;
  return (
    <div className={styles.composition}>
      <CompositionSection title={labels.manualDeposits} rows={composition.manualDeposits} labels={labels} />
      <CompositionSection title={labels.automatedStrategies} rows={composition.automatedStrategies} labels={labels} />
    </div>
  );
}
