import assert from "node:assert/strict";
import test from "node:test";

import { buildStrategiesListResponse, withoutCurrentValueWhenClosed } from "@/server/strategies/strategies.service";

const row = (status: string, value: number | null) => ({
  strategyExposureId: `${status}:${value}`,
  status,
  currentEstimatedValueUsd: value,
  displayValueUsd: value,
  closeValueUsd: status === "closed" ? value : null,
  totalRewardsUsd: 0,
  totalReturnUsd: null,
  coverageStatus: "partial",
  coverageReasonCodes: [],
});

const respond = (rows: unknown[], kpiRows: unknown[]) => buildStrategiesListResponse({
  walletAddress: "0xabc",
  chainId: 8453,
  analysisStatus: "ready",
  request: { status: "active", pageSize: 10, page: 1, selectedStrategyId: null } as never,
  rows: rows as never,
  kpiRows: kpiRows as never,
  selectedStrategy: null,
  availablePools: [],
});

test("a closed strategy has no current value and keeps its close value", () => {
  const [closed, active] = withoutCurrentValueWhenClosed([row("closed", 900), row("active", 100)]);

  assert.deepEqual([closed.currentEstimatedValueUsd, closed.displayValueUsd, closed.closeValueUsd], [null, null, 900]);
  assert.deepEqual([active.currentEstimatedValueUsd, active.displayValueUsd], [100, 100]);
});

test("the response counts every strategy, even when the filter matches none", () => {
  const closed = withoutCurrentValueWhenClosed([row("closed", 900)]);
  const response = respond([], closed);

  assert.equal(response.totalStrategyCount, 1);
  assert.equal(response.kpis.currentStrategyValueUsd, 0);
});

test("a wallet without strategies counts none and has no current value", () => {
  const response = respond([], []);

  assert.equal(response.totalStrategyCount, 0);
  assert.equal(response.kpis.currentStrategyValueUsd, null);
});

test("B-16: a table filter changes the rows, never the screen totals", () => {
  const all = [
    { ...row("active", 100), totalRewardsUsd: 5, totalReturnUsd: 10 },
    { ...row("closed", 900), totalRewardsUsd: 7, totalReturnUsd: -20 },
  ];
  const { kpis } = respond([all[0]], all);

  assert.deepEqual([kpis.totalClaimedRewardsUsd, kpis.totalReturnUsd, kpis.activeStrategyCount], [12, -10, 1]);
});
