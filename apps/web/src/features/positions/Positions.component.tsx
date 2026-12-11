"use client";

import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import {
  CabButton,
  CabCard,
  CabEmptyState,
  CabErrorPanel,
  CabLoadingPanel,
  CabSectionHeader,
  CabStack,
  DataTableEmptyState,
  DataTablePagination,
} from "@/design-system";
import { PositionDetailContainer } from "@/features/positions/PositionDetail.container";
import { PositionsFiltersBar } from "@/features/positions/components/PositionsFiltersBar";
import { PositionsKpiStrip } from "@/features/positions/components/PositionsKpiStrip";
import { PositionsTable } from "@/features/positions/components/PositionsTable";
import { PositionsViewControls } from "@/features/positions/components/PositionsViewControls";
import {
  activeFilterChips,
  derivePositionsEmptyState,
  mapPositionRow,
  mapPositionsKpis,
  type PositionsFilterChip,
  type PositionsScreenState,
} from "@/features/positions/positions.mappers";
import type { PositionsUrlState } from "@/features/positions/positions.urlState";
import type { PositionsTableColumnKey, PositionsTableDensity } from "@/features/positions/positions.viewPrefs";
import { POSITIONS_PAGE_SIZE_VALUES, type PositionsPageSize, type PositionsSort } from "@/server/positions/positions.contract";
import type { PositionsListResponse } from "@/server/positions/positions.types";

import styles from "@/features/positions/PositionsWorkspace.module.css";

type PositionsComponentProps = {
  screenState: PositionsScreenState;
  response: PositionsListResponse | null;
  state: PositionsUrlState;
  locale: string;
  hiddenColumns: PositionsTableColumnKey[];
  density: PositionsTableDensity;
  onToggleColumn: (column: PositionsTableColumnKey, hidden: boolean) => void;
  onDensityChange: (density: PositionsTableDensity) => void;
  onResetView: () => void;
  isRefreshing: boolean;
  listHref: string;
  onRetry: () => void;
  onChange: (patch: Partial<PositionsUrlState>) => void;
  onRemoveChip: (key: PositionsFilterChip["key"]) => void;
  onClearFilters: () => void;
  onSortChange: (sort: PositionsSort) => void;
  onSelectRow: (positionKey: string) => void;
  onCloseDetail: () => void;
};

export function PositionsComponent(input: PositionsComponentProps) {
  const { onCloseDetail } = input;
  const selected = input.state.selected;
  const { t } = useTranslation(["positions", "common", "coverage", "deposits"]);
  const translate = (key: string, options?: Record<string, unknown>) => t(key, options ?? {});

  useEffect(() => {
    if (!selected) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCloseDetail();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCloseDetail, selected]);

  if (input.screenState === "loading") return <CabLoadingPanel label={t("positions:list.loading")} />;
  if (input.screenState === "locked") {
    return <CabEmptyState title={t("positions:empty.locked.title")} description={t("positions:empty.locked.description")} />;
  }
  if (input.screenState === "error" || !input.response) {
    return (
      <CabErrorPanel
        title={t("positions:list.error.title")}
        description={t("positions:list.error.description")}
        retryLabel={t("positions:list.error.action")}
        onRetry={input.onRetry}
      />
    );
  }

  const response = input.response;
  const rows = response.items.map((position) => mapPositionRow(position, input.locale, translate));
  const chips = activeFilterChips(input.state, response.availablePools, translate);
  const empty = derivePositionsEmptyState({ ...response, itemCount: rows.length }, input.state);
  const emptyState = empty === "no_positions"
    ? <DataTableEmptyState title={t("positions:empty.noPositions.title")} description={t("positions:empty.noPositions.description")} />
    : empty === "no_strategy"
      ? <DataTableEmptyState title={t("positions:empty.noStrategy.title")} description={t("positions:empty.noStrategy.description")} />
      : (
        <CabStack gap="$2" alignItems="center">
          <DataTableEmptyState title={t("positions:empty.filtered.title")} description={t("positions:empty.filtered.description")} />
          <CabButton tone="secondary" density="compact" onPress={input.onClearFilters}>{t("positions:empty.filtered.action")}</CabButton>
        </CabStack>
      );

  return (
    <div className={[styles.workspace, selected ? styles.withDetail : ""].filter(Boolean).join(" ")}>
      <div className={styles.listColumn}>
        <CabStack gap="$4">
          {/* Coverage stays per row and in the detail: no second page-level coverage banner (FR-030). */}
          <CabSectionHeader title={t("positions:title")} subtitle={t("positions:subtitle")} />
          {input.state.notFound ? (
            <CabEmptyState title={t("positions:notFound.title")} description={t("positions:notFound.description")} />
          ) : null}
          <PositionsKpiStrip items={mapPositionsKpis(response.kpis, input.locale, translate)} />
          <PositionsFiltersBar
            state={input.state}
            pools={response.availablePools}
            protocols={response.availableProtocols}
            chips={chips}
            onChange={input.onChange}
            onRemoveChip={input.onRemoveChip}
            onClearFilters={input.onClearFilters}
          />
          <PositionsTable
            rows={rows}
            loading={input.isRefreshing}
            hiddenColumns={input.hiddenColumns}
            density={input.density}
            toolbar={(
              <PositionsViewControls
                hiddenColumns={input.hiddenColumns}
                density={input.density}
                onToggleColumn={input.onToggleColumn}
                onDensityChange={input.onDensityChange}
                onReset={input.onResetView}
              />
            )}
            sort={input.state.sort}
            selectedKey={selected}
            emptyState={emptyState}
            onSortChange={input.onSortChange}
            onSelectRow={input.onSelectRow}
          />
          <DataTablePagination
            page={response.page.page}
            pageSize={response.page.pageSize}
            totalRows={response.page.totalCount}
            totalPages={response.page.totalPages}
            pageSizeOptions={[...POSITIONS_PAGE_SIZE_VALUES]}
            loading={input.isRefreshing}
            labels={{
              previous: t("common:previous"),
              next: t("common:next"),
              page: (page, totalPages) => t("common:pageIndicator", { page, totalPages }),
              rowsPerPage: t("common:rowsPerPage"),
              showing: (from, to, total) => t("common:showingRange", { from, to, total }),
            }}
            onPageChange={(page) => input.onChange({ page })}
            onPageSizeChange={(pageSize) => input.onChange({ pageSize: pageSize as PositionsPageSize, page: 1 })}
          />
        </CabStack>
      </div>
      {selected ? (
        <aside className={styles.detailColumn}>
          <div className={styles.detailBody}>
            <CabCard density="spacious">
              <PositionDetailContainer positionKey={selected} onClose={onCloseDetail} backHref={input.listHref} showFullScreenLink />
            </CabCard>
          </div>
        </aside>
      ) : null}
    </div>
  );
}
