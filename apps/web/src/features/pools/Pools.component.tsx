"use client";

import { useTranslation } from "react-i18next";

import {
  CabDetailSheet,
  CabEmptyState,
  CabErrorPanel,
  CabLoadingPanel,
  CabSectionHeader,
  CabStack,
  DataTablePagination,
} from "@/design-system";
import { useDetailSheetLabels } from "@/features/shared/useDetailSheet";
import { PoolDetailComponent } from "@/features/pools/PoolDetail.component";
import { PoolsFiltersBar } from "@/features/pools/components/PoolsFiltersBar";
import { PoolsMetricRail } from "@/features/pools/components/PoolsMetricRail";
import { PoolsTable } from "@/features/pools/components/PoolsTable";
import { getPoolStatusColumnKey, getPoolsCoverageLabelKey } from "@/features/pools/pools.mappers";
import type { PoolDetailRange, PoolDetailViewModel, PoolsListFilters, PoolsListViewModel, PoolsScreenState } from "@/features/pools/pools.types";

import styles from "@/features/pools/PoolsWorkspace.module.css";

type PoolsComponentProps = {
  screenState: PoolsScreenState;
  viewModel: PoolsListViewModel | null;
  filters: PoolsListFilters;
  selectedPoolId?: string | null;
  errorCode: string | null;
  isRefreshing?: boolean;
  pagination: {
    page: number;
    pageSize: number;
    totalRows: number;
    totalPages: number;
    pageSizeOptions: number[];
  };
  detailPanel?: {
    poolId: string;
    screenState: "loading" | "ready" | "error" | "locked";
    viewModel: PoolDetailViewModel | null;
    errorCode: string | null;
    range: PoolDetailRange;
    onRangeChange: (range: PoolDetailRange) => void;
    onRetry: () => void;
    onOpenDeposits?: () => void; // Added onOpenDeposits
  } | null;
  onRetry: () => void;
  onSearchChange: (value: string) => void;
  onStatusChange: (value: PoolsListFilters["status"]) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onSelectPool: (poolId: string) => void;
  onCloseDetail: () => void;
  onPreviousRow?: () => void;
  onNextRow?: () => void;
  sheetPosition: { position: number; total: number } | null;
};

export function PoolsComponent(input: PoolsComponentProps) {
  const { t } = useTranslation(["pools", "coverage", "common"]);
  const sheetLabels = useDetailSheetLabels();

  if (input.screenState === "loading") {
    return <CabLoadingPanel label={t("pools:states.loading")} />;
  }

  if (input.screenState === "locked") {
    return (
      <CabEmptyState
        title={t("pools:states.lockedTitle")}
        description={t("pools:states.lockedDescription")}
      />
    );
  }

  if (input.screenState === "error") {
    return (
      <CabErrorPanel
        title={t("pools:states.errorTitle")}
        description={t(`pools:states.errors.${input.errorCode}`, {
          defaultValue: t("pools:states.errorDescription"),
        })}
        retryLabel={t("pools:actions.retry")}
        onRetry={input.onRetry}
      />
    );
  }

  if (input.screenState === "empty" || !input.viewModel) {
    return (
      <CabEmptyState
        title={t("pools:states.emptyTitle")}
        description={t("pools:states.emptyDescription")}
      />
    );
  }

  return (
    <div className={styles.workspace}>
      <div className={styles.listColumn}>
        <CabStack gap="$3">
          <CabSectionHeader title={t("pools:title")} subtitle={t("pools:subtitle")} />
          <PoolsFiltersBar
            filters={input.filters}
            searchPlaceholder={t("pools:filters.searchPlaceholder")}
            labels={{
              all: t("pools:filters.statusAll"),
              active: t("pools:filters.statusActive"),
              closed: t("pools:filters.statusClosed"),
            }}
            onSearchChange={input.onSearchChange}
            onStatusChange={input.onStatusChange}
          />
          <PoolsMetricRail
            labels={{
              poolsWithPosition: t("pools:metrics.poolsWithPosition"),
              currentValue: t("pools:metrics.currentValue"),
              impermanentLoss: t("pools:metrics.impermanentLoss"),
              rewards: t("pools:metrics.totalRewards"),
              estimatedReturn: t("pools:metrics.estimatedReturn"),
              activeInRange: t("pools:metrics.activeInRange"),
              poolsInHistory: t("pools:messages.poolsInHistory", { total: input.viewModel.formattedSummary.poolCount }),
              activeInRangeMeta: t("pools:messages.activeInRangeMeta", {
                active: input.viewModel.formattedSummary.activeInRangePoolCount,
                total: input.viewModel.formattedSummary.activePoolCount,
              }),
              unavailable: t("pools:values.unavailable"),
            }}
            values={input.viewModel.formattedSummary}
            series={input.viewModel.summarySeries}
            gauge={{
              activeInRangePoolCount: input.viewModel.summary.activeInRangePoolCount,
              activePoolCount: input.viewModel.summary.activePoolCount,
            }}
          />
          <PoolsTable
            items={input.viewModel.items}
            selectedPoolId={input.selectedPoolId}
            labels={{
              pool: t("pools:title"),
              value: t("pools:table.value"),
              averageCapital: t("pools:table.averageCapital"),
              valueAsOf: (value) => t("pools:valueAsOf", { value }),
              idleValue: (value) => t("pools:values.idleValueAmount", { value }),
              idleValueAsOf: (value, date) => t("pools:values.idleValueAmountAsOf", { value, date }),
              portfolioShare: t("pools:table.portfolioShare"),
              rewards: t("pools:table.rewards"),
              apr: t("pools:table.apr"),
              status: t("pools:table.status"),
              coverage: t("pools:table.coverage"),
              latestActivity: t("pools:table.latestActivity"),
              inRange: t("pools:table.inRange"),
              outOfRange: t("pools:table.outOfRange"),
              unknown: t("pools:values.unavailable"),
              estimatedMetrics: t("pools:table.estimatedMetrics"),
            }}
            getCoverageLabel={(coverageStatus) => t(getPoolsCoverageLabelKey(coverageStatus))}
            getStatusLabel={(pool) => t(getPoolStatusColumnKey(pool))}
            onSelect={input.onSelectPool}
          />
          <DataTablePagination
            page={input.pagination.page}
            pageSize={input.pagination.pageSize}
            totalRows={input.pagination.totalRows}
            totalPages={input.pagination.totalPages}
            pageSizeOptions={input.pagination.pageSizeOptions}
            loading={input.isRefreshing}
            labels={{
              previous: t("common:previous"),
              next: t("common:next"),
              page: (page, totalPages) => t("common:pageIndicator", { page, totalPages }),
              rowsPerPage: t("common:rowsPerPage"),
              showing: (from, to, total) => t("common:showingRange", { from, to, total }),
            }}
            onPageChange={input.onPageChange}
            onPageSizeChange={input.onPageSizeChange}
          />
        </CabStack>
      </div>
      <CabDetailSheet
        open={Boolean(input.detailPanel)}
        onClose={input.onCloseDetail}
        title={input.viewModel.items.find((item) => item.poolId === input.selectedPoolId)?.label ?? t("pools:sections.detail")}
        subtitle={null}
        labels={sheetLabels}
        onPrevious={input.onPreviousRow}
        onNext={input.onNextRow}
        position={input.sheetPosition}
        rowId={input.selectedPoolId ?? null}
      >
        {input.detailPanel ? (
          <PoolDetailComponent
            screenState={input.detailPanel.screenState}
            viewModel={input.detailPanel.viewModel}
            errorCode={input.detailPanel.errorCode}
            range={input.detailPanel.range}
            onRangeChange={input.detailPanel.onRangeChange}
            onRetry={input.detailPanel.onRetry}
            onOpenDeposits={input.detailPanel.onOpenDeposits}
          />
        ) : null}
      </CabDetailSheet>
    </div>
  );
}
