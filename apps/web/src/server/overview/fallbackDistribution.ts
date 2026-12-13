import type { OverviewResponse } from "@/server/overview/overview.types";

type Slice = OverviewResponse["distribution"]["slices"][number];

/**
 * Distribution slices when only provider data is available (no analyzed positions): idle funds and
 * deployed positions as one slice each. The deployed total has no breakdown, so it is not labelled
 * as manual deposits or automated strategies.
 */
export function fallbackDistributionSlices(metrics: { idleValueUsd: number | null; deployedValueUsd: number | null }): Slice[] {
  const slices: Slice[] = [];
  if (metrics.idleValueUsd && metrics.idleValueUsd > 0) {
    slices.push({ dimension: "idle", label: "Idle assets", valueUsd: metrics.idleValueUsd, coverageStatus: "partial", composition: null });
  }
  if (metrics.deployedValueUsd && metrics.deployedValueUsd > 0) {
    slices.push({ dimension: "deployed", label: "Deployed positions", valueUsd: metrics.deployedValueUsd, coverageStatus: "partial", composition: null });
  }
  return slices;
}
