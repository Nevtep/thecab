"use client";

import { useTranslation } from "react-i18next";

import { CabAccordion, CabButton, CabFilterBar, CabInput, CabText } from "@/design-system";
import type { PositionsFilterChip } from "@/features/positions/positions.mappers";
import type { PositionsUrlState } from "@/features/positions/positions.urlState";
import {
  POSITIONS_COVERAGE_FILTER_VALUES,
  POSITIONS_KIND_FILTER_VALUES,
  POSITIONS_RETURN_SIGN_FILTER_VALUES,
  POSITIONS_SORT_VALUES,
  POSITIONS_STATUS_FILTER_VALUES,
  type PositionsProtocolFilter,
} from "@/server/positions/positions.contract";

import styles from "@/features/positions/PositionsWorkspace.module.css";

type Props = {
  state: PositionsUrlState;
  pools: Array<{ poolId: string; label: string }>;
  protocols: Exclude<PositionsProtocolFilter, "all">[];
  chips: PositionsFilterChip[];
  onChange: (patch: Partial<PositionsUrlState>) => void;
  onRemoveChip: (key: PositionsFilterChip["key"]) => void;
  onClearFilters: () => void;
};

function Segmented<T extends string>({ label, value, options, onSelect }: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onSelect: (value: T) => void;
}) {
  return (
    <div className={styles.filterGroup}>
      <CabText variant="caption">{label}</CabText>
      {options.map((option) => (
        <CabButton key={option.value} tone={value === option.value ? "technical" : "secondary"} density="compact" onPress={() => onSelect(option.value)}>
          {option.label}
        </CabButton>
      ))}
    </div>
  );
}

/** Filters of the Positions view (spec 019 FR-019), the same for both kinds; active filters show as removable chips. */
export function PositionsFiltersBar({ state, pools, protocols, chips, onChange, onRemoveChip, onClearFilters }: Props) {
  const { t } = useTranslation(["positions", "coverage"]);
  return (
    <CabFilterBar>
      <div className={styles.filtersBar}>
        <CabInput
          value={state.search}
          placeholder={t("positions:filters.searchPlaceholder")}
          aria-label={t("positions:filters.search")}
          onChangeText={(search) => onChange({ search })}
          density="compact"
          className={styles.searchInput}
        />
        <Segmented
          label={t("positions:filters.kind.label")}
          value={state.kind}
          options={POSITIONS_KIND_FILTER_VALUES.map((value) => ({ value, label: t(`positions:filters.kind.${value}`) }))}
          onSelect={(kind) => onChange({ kind })}
        />
        <Segmented
          label={t("positions:filters.status.label")}
          value={state.status}
          options={POSITIONS_STATUS_FILTER_VALUES.map((value) => ({
            value,
            label: value === "open_in_range" || value === "open_out_of_range"
              ? `${t(`positions:filters.status.${value}`)} ${t("positions:filters.depositsOnly")}`
              : t(`positions:filters.status.${value}`),
          }))}
          onSelect={(status) => onChange({ status })}
        />
        <Segmented
          label={t("positions:filters.sort.label")}
          value={state.sort}
          options={POSITIONS_SORT_VALUES.map((value) => ({ value, label: t(`positions:filters.sort.${value}`) }))}
          onSelect={(sort) => onChange({ sort })}
        />
        <CabAccordion
          items={[{
            value: "more-filters",
            header: <CabText variant="label">{t("positions:filters.more")}</CabText>,
            content: (
              <div className={styles.filtersBar}>
                <Segmented
                  label={t("positions:filters.protocol.label")}
                  value={state.protocol}
                  options={[
                    { value: "all" as PositionsProtocolFilter, label: t("positions:filters.protocol.all") },
                    ...protocols.map((value) => ({ value: value as PositionsProtocolFilter, label: `${t(`positions:protocol.${value}`)} ${t("positions:filters.strategiesOnly")}` })),
                  ]}
                  onSelect={(protocol) => onChange({ protocol })}
                />
                <Segmented
                  label={t("positions:filters.returnSign.label")}
                  value={state.returnSign}
                  options={POSITIONS_RETURN_SIGN_FILTER_VALUES.map((value) => ({ value, label: t(`positions:filters.returnSign.${value}`) }))}
                  onSelect={(returnSign) => onChange({ returnSign })}
                />
                <Segmented
                  label={t("positions:filters.coverage.label")}
                  value={state.coverage}
                  options={POSITIONS_COVERAGE_FILTER_VALUES.map((value) => ({
                    value,
                    label: value === "all" ? t("positions:filters.coverage.all") : t(`coverage:level.${value}`),
                  }))}
                  onSelect={(coverage) => onChange({ coverage })}
                />
                <Segmented
                  label={t("positions:filters.pool")}
                  value={state.poolId ?? ""}
                  options={[{ value: "", label: t("positions:filters.kind.all") }, ...pools.map((pool) => ({ value: pool.poolId, label: pool.label }))]}
                  onSelect={(poolId) => onChange({ poolId: poolId || null })}
                />
                <div className={styles.filterGroup}>
                  <CabText variant="caption">{t("positions:filters.dates.label")}</CabText>
                  <CabInput
                    type="date"
                    value={state.from ?? ""}
                    aria-label={t("positions:filters.dates.from")}
                    onChangeText={(value) => onChange({ from: value.trim() || null })}
                    width="min(100%, 180px)"
                  />
                  <CabInput
                    type="date"
                    value={state.to ?? ""}
                    aria-label={t("positions:filters.dates.to")}
                    onChangeText={(value) => onChange({ to: value.trim() || null })}
                    width="min(100%, 180px)"
                  />
                </div>
              </div>
            ),
          }]}
        />
        {chips.length > 0 ? (
          <div className={styles.chips}>
            {chips.map((chip) => (
              <CabButton
                key={chip.key}
                tone="technical"
                density="compact"
                aria-label={t("positions:filters.remove", { label: chip.label })}
                onPress={() => onRemoveChip(chip.key)}
              >
                {`${chip.label} ×`}
              </CabButton>
            ))}
            <CabButton tone="secondary" density="compact" onPress={onClearFilters}>
              {t("positions:filters.clearFilters")}
            </CabButton>
          </div>
        ) : null}
      </div>
    </CabFilterBar>
  );
}
