import assert from "node:assert/strict";
import test from "node:test";

import { buildKpiSeries, formatPendingAmount, tokenOptionLabel, formatKpiContextValue } from "@/features/rewards/rewardsKpi";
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

test("two tokens with one symbol stay apart in the token filter", () => {
  const tokens = [
    { tokenAddress: "0x1111111111111111111111111111111111111111", symbol: "AERO" },
    { tokenAddress: "0x2222222222222222222222222222222222222222", symbol: "AERO" },
    { tokenAddress: "0x3333333333333333333333333333333333333333", symbol: "USDC" },
  ];

  assert.deepEqual(tokens.map((token) => tokenOptionLabel(token, tokens)), ["AERO (0x1111…1111)", "AERO (0x2222…2222)", "USDC"]);
});

test("one token listed twice keeps its plain symbol", () => {
  const token = { tokenAddress: "0x1111111111111111111111111111111111111111", symbol: "AERO" };

  assert.equal(tokenOptionLabel(token, [token, token]), "AERO");
});
