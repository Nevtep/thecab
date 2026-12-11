"use client";

import { buildKpiSeries, formatKpiContextValue } from "@/features/rewards/rewardsKpi";
import { CabImpactMetricCard, cabColors } from "@/design-system";
import type { RewardsKpi, RewardsOverTimeBucket } from "@/features/rewards/rewards.types";

import styles from "@/features/rewards/RewardsWorkspace.module.css";

type Props = {
  kpis: RewardsKpi[];
  buckets: RewardsOverTimeBucket[];
  labels: {
    getLabel: (key: string) => string;
    formatValue: (kpi: RewardsKpi) => string;
    getCoverageLabel: (coverage: string) => string;
    formatUsd: (value: number) => string;
    locale: string;
  };
};

function resolveAccentColor(kpi: RewardsKpi) {
  if (kpi.id === "estimatedRewardReturn") return cabColors.brand.cabGold;
  if (kpi.id === "resolvedRewardsValue") return cabColors.brand.signalTeal;
  if (kpi.id === "unresolvedExcludedValue") return cabColors.semantic.danger;
  if (kpi.id === "rewardEvents") return cabColors.brand.electricBlue;
  return cabColors.brandExtended.signalTealUi;
}

function resolveIconName(kpi: RewardsKpi) {
  if (kpi.id === "estimatedRewardReturn") return "activity" as const;
  if (kpi.id === "unresolvedExcludedValue") return "warning" as const;
  if (kpi.id === "resolvedRewardsValue") return "radar" as const;
  if (kpi.id === "rewardEvents") return "rewards" as const;
  return "coins" as const;
}

export function RewardsKpiStrip({ kpis, buckets, labels }: Props) {
  return (
    <div className={styles.kpiGrid}>
      {kpis.map((kpi) => (
        <CabImpactMetricCard
          key={kpi.id}
          size="compact"
          label={labels.getLabel(kpi.labelKey)}
          value={labels.formatValue(kpi) || labels.getCoverageLabel("unavailable")}
          iconName={resolveIconName(kpi)}
          accentColor={resolveAccentColor(kpi)}
          series={buildKpiSeries(kpi, buckets)}
          meta={kpi.breakdown
            ? kpi.breakdown.map((part) => `${labels.getLabel(part.labelKey)} ${labels.formatUsd(part.value)}`).join(" · ")
            : `${labels.getLabel(kpi.context.labelKey)}${formatKpiContextValue(kpi.context.labelKey, kpi.context.value, labels.locale)}`}
        />
      ))}
    </div>
  );
}
