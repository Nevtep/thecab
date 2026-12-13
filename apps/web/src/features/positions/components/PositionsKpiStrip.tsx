"use client";

import { CabImpactMetricCard, cabColors } from "@/design-system";
import type { PositionsKpiViewModel } from "@/features/positions/positions.mappers";

import styles from "@/features/positions/PositionsWorkspace.module.css";

const ICONS = {
  count: "radar",
  netCapital: "coins",
  currentValue: "dashboard",
  rewards: "rewards",
  impermanentLoss: "activity",
  differenceVsHolding: "activity",
  realizedPnl: "coins",
  totalReturn: "activity",
} as const;

/** KPI strip of the filtered set (spec 019 FR-009); a partial KPI says what it includes and excludes. */
export function PositionsKpiStrip({ items }: { items: PositionsKpiViewModel[] }) {
  return (
    <div className={styles.kpiGrid4}>
      {items.map((item) => (
        <CabImpactMetricCard
          key={item.key}
          size="compact"
          label={item.label}
          value={item.value}
          meta={item.meta}
          iconName={ICONS[item.key as keyof typeof ICONS] ?? "activity"}
          accentColor={item.partial ? cabColors.semantic.warning : cabColors.semantic.success}
        />
      ))}
    </div>
  );
}
