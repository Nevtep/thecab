import assert from "node:assert/strict";
import test from "node:test";

import { buildKpiSeries, formatKpiContextValue } from "@/features/rewards/rewardsKpi";
import type { RewardsKpi, RewardsOverTimeBucket } from "@/features/rewards/rewards.types";

const bucket = {
  claimedValueUsd: "10", resolvedValueUsd: "8", unresolvedExcludedValueUsd: "2", rewardEventCount: 3,
  estimatedRewardReturnPct: "2200.00",
} as RewardsOverTimeBucket;

test("the reward APR card has no sparkline of one-day annualized spikes", () => {
  assert.deepEqual(buildKpiSeries({ id: "estimatedRewardReturn" } as RewardsKpi, [bucket]), []);
  assert.deepEqual(buildKpiSeries({ id: "resolvedRewardsValue" } as RewardsKpi, [bucket]), [8]);
});

test("a share of the total is shown as a percentage", () => {
  assert.equal(formatKpiContextValue("rewards:kpis.ofTotal", "98.5"), " 98.5%");
  assert.equal(formatKpiContextValue("rewards:kpis.allHistory", undefined), "");
});
