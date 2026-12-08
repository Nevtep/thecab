import type { RewardsKpi, RewardsOverTimeBucket } from "@/features/rewards/rewards.types";

/** The reward APR card has no series: each daily bucket annualizes one day and reads as a return spike. */
export function buildKpiSeries(kpi: RewardsKpi, buckets: RewardsOverTimeBucket[]) {
  if (kpi.id === "estimatedRewardReturn") return [];
  return buckets.map((bucket) => {
    if (kpi.id === "rewardEvents") return bucket.rewardEventCount;
    if (kpi.id === "resolvedRewardsValue") return Number(bucket.resolvedValueUsd);
    if (kpi.id === "unresolvedExcludedValue") return Number(bucket.unresolvedExcludedValueUsd);
    return Number(bucket.claimedValueUsd);
  });
}

export function formatKpiContextValue(labelKey: string, value: string | number | null | undefined) {
  if (value === undefined || value === null) return "";
  return labelKey === "rewards:kpis.ofTotal" ? ` ${value}%` : ` ${value}`;
}
