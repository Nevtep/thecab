"use client";

import { CabBox, CabImpactMetricCard, cabColors } from "@/design-system";
import type { GovernanceKpiId } from "@/features/governance/governance.kpis";

import styles from "@/features/governance/GovernanceWorkspace.module.css";

type KpiDefinition = {
  id: GovernanceKpiId;
  labelKey: string;
  iconName: "lock" | "governance" | "coins" | "radar";
  accentColor: string;
};

const kpis: KpiDefinition[] = [
  { id: "lockedAero", labelKey: "governance:kpis.lockedAero", iconName: "lock", accentColor: cabColors.brand.signalTeal },
  { id: "veAeroExposure", labelKey: "governance:kpis.veAeroExposure", iconName: "governance", accentColor: cabColors.brand.electricBlue },
  { id: "lockExpiry", labelKey: "governance:kpis.lockExpiry", iconName: "lock", accentColor: cabColors.brand.cabGold },
  { id: "locks", labelKey: "governance:kpis.locks", iconName: "lock", accentColor: cabColors.brand.cabGold },
  { id: "governanceRewardsClaimedUsd", labelKey: "governance:kpis.governanceRewards", iconName: "coins", accentColor: cabColors.semantic.info },
  { id: "estimatedGovernanceReturn", labelKey: "governance:kpis.estimatedReturn", iconName: "radar", accentColor: cabColors.dataViz.violet },
  { id: "coverage", labelKey: "governance:kpis.coverage", iconName: "radar", accentColor: cabColors.semantic.success },
];

type Props = {
  ids: GovernanceKpiId[];
  labels: {
    getLabel: (key: string) => string;
    formatValue: (id: GovernanceKpiId) => string;
    getMeta: (id: GovernanceKpiId) => string | null;
  };
};

export function GovernanceKpiStrip({ ids, labels }: Props) {
  return (
    <CabBox className={styles.kpiGrid}>
      {kpis.filter((kpi) => ids.includes(kpi.id)).map((kpi) => (
        <CabImpactMetricCard
          key={kpi.id}
          label={labels.getLabel(kpi.labelKey)}
          value={labels.formatValue(kpi.id)}
          iconName={kpi.iconName}
          accentColor={kpi.accentColor}
          meta={labels.getMeta(kpi.id)}
          size="compact"
        />
      ))}
    </CabBox>
  );
}
