import assert from "node:assert/strict";
import test from "node:test";

import { buildKpiSeries, formatPendingAmount, formatKpiContextValue } from "@/features/rewards/rewardsKpi";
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

test("a pending amount below the display precision reads as a lower bound", () => {
  assert.equal(formatPendingAmount(1e-9, "en", "—"), "<0.000001");
  assert.equal(formatPendingAmount(1.5, "en", "—"), "1.5");
  assert.equal(formatPendingAmount(null, "en", "—"), "—");
});
