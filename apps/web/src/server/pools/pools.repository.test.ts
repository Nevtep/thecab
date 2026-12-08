import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import * as repository from "@/server/pools/pools.repository";

test("pools repository exports listPoolSummaries, readPoolSummarySeries, readPoolHistory, readPoolTimeline", () => {
  assert.equal(typeof repository.listPoolSummaries, "function");
  assert.equal(typeof repository.readPoolSummarySeries, "function");
  assert.equal(typeof repository.readPoolHistory, "function");
  assert.equal(typeof repository.readPoolTimeline, "function");
});

test("pools repository keeps v2 pool ids away from legacy uuid tables", () => {
  const source = readFileSync(resolve(process.cwd(), "src/server/pools/pools.repository.ts"), "utf8");

  assert.match(source, /export async function readPoolSummarySeries[\s\S]*readEngineV2SurfaceRows/);
  assert.match(source, /export async function readPoolTimeline[\s\S]*readEngineV2SurfaceRows/);
  assert.match(source, /export async function readPoolPositions[\s\S]*readEngineV2SurfaceRows/);
  assert.doesNotMatch(source, /from\(poolHistorySnapshots\)|from\(poolTimelineEvents\)|from\(deposits\)|from\(strategyExposures\)/);
});

test("normalizeEngineV2PoolSummaryRow prefers the latest cumulative rewards from history", () => {
  const row = repository.normalizeEngineV2PoolSummaryRow({
    poolId: "8453:0xpool",
    label: "WETH / USDC 100",
    poolAddress: "0xpool",
    tokenSymbols: ["WETH", "USDC"],
    feeTierLabel: "100",
    poolType: "cl",
    protocolFamily: "aerodrome",
    status: "active",
    exposureMix: "mixed",
    currentAttributedValueUsd: 1000,
    capitalEnteredUsd: 1000,
    capitalWithdrawnUsd: 0,
    capitalInvestedUsd: 1000,
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    totalRewardsUsd: 1000000,
    investedDays: null,
    totalReturnPct: null,
    annualizedReturnPct: null,
    isInRange: null,
    coverageStatus: "full",
    coverageReasonCodes: [],
    latestActivityAt: "2026-06-01T00:00:00.000Z",
    strategyLabels: [],
    metricsEstimated: true,
    coveredStartDayUtc: "2026-05-01",
    coveredEndDayUtc: "2026-06-01",
    currentManualValueUsd: 500,
    currentStrategyValueUsd: 500,
    currentResidualValueUsd: 0,
    history: {
      points: [
        { dayUtc: "2026-05-31", rewardValueUsd: 100, cumulativeRewardsUsd: 25000 },
        { dayUtc: "2026-06-01", rewardValueUsd: 150, cumulativeRewardsUsd: 25150 },
      ],
    },
  });

  assert.equal(row.totalRewardsUsd, 25150);
});

test("list pool normalization keeps only pools backed by manual or strategy exposure", () => {
  const visible = repository.normalizeEngineV2PoolSummaryRow({
    poolId: "8453:0xpool-visible",
    label: "WETH / USDC 100",
    poolAddress: "0xpool-visible",
    tokenSymbols: ["WETH", "USDC"],
    feeTierLabel: "100",
    poolType: "cl",
    protocolFamily: "aerodrome",
    status: "active",
    exposureMix: "manual",
    currentAttributedValueUsd: 0,
    capitalEnteredUsd: 1000,
    capitalWithdrawnUsd: 1000,
    capitalInvestedUsd: 0,
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    totalRewardsUsd: 10,
    investedDays: null,
    totalReturnPct: null,
    annualizedReturnPct: null,
    isInRange: null,
    coverageStatus: "full",
    coverageReasonCodes: [],
    latestActivityAt: null,
    strategyLabels: [],
    metricsEstimated: true,
    coveredStartDayUtc: "2026-05-01",
    coveredEndDayUtc: "2026-06-01",
    currentManualValueUsd: 0,
    currentStrategyValueUsd: 0,
    currentResidualValueUsd: 0,
    positions: { manualDeposits: [{ depositId: "dep-1" }], automatedStrategies: [] },
  });

  assert.equal(visible.label, "WETH / USDC 100");
});

test("a closed pool that only had a strategy stays listed, so the screen total keeps its rewards", () => {
  const closed = { positions: { manualDeposits: [], automatedStrategies: [] }, currentManualValueUsd: 0, currentStrategyValueUsd: 0 };

  assert.equal(repository.hasVisibleEngineV2PoolExposure({ ...closed, capitalEnteredUsd: 1687.06, totalRewardsUsd: 52.94 } as never), true);
  assert.equal(repository.hasVisibleEngineV2PoolExposure({ ...closed, capitalEnteredUsd: 0, totalRewardsUsd: 1.67 } as never), true);
  assert.equal(repository.hasVisibleEngineV2PoolExposure({ ...closed, capitalEnteredUsd: 0, totalRewardsUsd: 0 } as never), false);
});

test("pool normalization marks pools with only closed exposure as closed", () => {
  const closed = repository.normalizeEngineV2PoolSummaryRow({
    poolId: "8453:0xpool-closed",
    label: "WETH / USDC Volatile",
    poolAddress: "0xpool-closed",
    tokenSymbols: ["WETH", "USDC"],
    feeTierLabel: null,
    poolType: "volatile",
    protocolFamily: "aerodrome",
    status: "active",
    exposureMix: "manual",
    currentAttributedValueUsd: 14506.55,
    capitalEnteredUsd: 14506.55,
    capitalWithdrawnUsd: 14506.55,
    capitalInvestedUsd: 0,
    realizedPnlUsd: null,
    unrealizedPnlUsd: null,
    totalRewardsUsd: 42.22,
    investedDays: null,
    totalReturnPct: null,
    annualizedReturnPct: null,
    isInRange: null,
    coverageStatus: "partial",
    coverageReasonCodes: ["missing_explicit_evidence"],
    latestActivityAt: "2026-03-05T13:52:00.000Z",
    strategyLabels: [],
    metricsEstimated: true,
    coveredStartDayUtc: "2026-03-05",
    coveredEndDayUtc: "2026-06-02",
    currentManualValueUsd: 14506.55,
    currentStrategyValueUsd: 0,
    currentResidualValueUsd: 0,
    positions: {
      manualDeposits: [{ depositId: "dep-closed", status: "closed" }],
      automatedStrategies: [],
    },
  });

  assert.equal(closed.status, "closed");
  assert.equal(closed.currentAttributedValueUsd, 0);
});
