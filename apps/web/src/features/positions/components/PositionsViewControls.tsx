"use client";

import { useTranslation } from "react-i18next";

import { CabAccordion, CabButton, CabText } from "@/design-system";
import {
  POSITIONS_TOGGLEABLE_COLUMN_KEYS,
  type PositionsTableColumnKey,
  type PositionsTableDensity,
} from "@/features/positions/positions.viewPrefs";

import styles from "@/features/positions/PositionsWorkspace.module.css";

type Props = {
  hiddenColumns: PositionsTableColumnKey[];
  density: PositionsTableDensity;
  onToggleColumn: (column: PositionsTableColumnKey, hidden: boolean) => void;
  onDensityChange: (density: PositionsTableDensity) => void;
  onReset: () => void;
};

/** Column visibility and density of the list (FR-008), persisted per wallet and chain. */
export function PositionsViewControls({ hiddenColumns, density, onToggleColumn, onDensityChange, onReset }: Props) {
  const { t } = useTranslation(["positions"]);
  const hidden = new Set(hiddenColumns);
  return (
    <CabAccordion
      items={[{
        value: "view-controls",
        header: <CabText variant="label">{t("positions:view.title")}</CabText>,
        content: (
          <div className={styles.filtersBar}>
            <div className={styles.filterGroup}>
              <CabText variant="caption">{t("positions:view.columns")}</CabText>
              {POSITIONS_TOGGLEABLE_COLUMN_KEYS.map((column) => {
                const isHidden = hidden.has(column);
                return (
                  <CabButton
                    key={column}
                    tone={isHidden ? "secondary" : "technical"}
                    density="compact"
                    aria-pressed={!isHidden}
                    onPress={() => onToggleColumn(column, !isHidden)}
                  >
                    {t(`positions:columns.${column}`)}
                  </CabButton>
                );
              })}
            </div>
            <div className={styles.filterGroup}>
              <CabText variant="caption">{t("positions:view.density.label")}</CabText>
              {(["comfortable", "compact"] as const).map((value) => (
                <CabButton key={value} tone={density === value ? "technical" : "secondary"} density="compact" onPress={() => onDensityChange(value)}>
                  {t(`positions:view.density.${value}`)}
                </CabButton>
              ))}
              <CabButton tone="secondary" density="compact" onPress={onReset}>{t("positions:view.reset")}</CabButton>
            </div>
          </div>
        ),
      }]}
    />
  );
}
