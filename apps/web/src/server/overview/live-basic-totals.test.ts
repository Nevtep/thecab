import assert from "node:assert/strict";
import test from "node:test";

import { buildOverviewSnapshotMetrics, splitOverviewDeployedValues } from "@/server/overview/getRecentOverview";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

function row(amount: number, isFullRange: boolean) {
  return {
    family: "manual_deposit",
    primaryTokenAddress: USDC,
    primaryTokenSymbol: "USDC",
    primaryTokenAmount: amount,
    secondaryTokenAddress: null,
    secondaryTokenSymbol: null,
    secondaryTokenAmount: null,
    valueUsd: amount,
    metadata: isFullRange ? { isFullRange: true } : {},
  } as never;
}

const prices = new Map([[USDC, { priceUsd: 1, pricedAt: null, confidence: "high" as const }]]);

test("live basic positions count in the totals and stay out of the chart inputs", () => {
  const split = splitOverviewDeployedValues(8453, [row(100, false), row(40, true)], prices);

  assert.equal(split.deployedValueUsd, 140);
  assert.equal(split.chartDeployedValueUsd, 100);
  assert.equal(split.basicValueUsd, 40);
  assert.equal(split.chartRows.length, 1);
});

test("without basic positions the totals equal the chart inputs", () => {
  const split = splitOverviewDeployedValues(8453, [row(100, false)], prices);

  assert.equal(split.deployedValueUsd, split.chartDeployedValueUsd);
  assert.equal(split.basicValueUsd, null);
});

test("a wallet with only basic positions leaves the chart without a deployed value", () => {
  const split = splitOverviewDeployedValues(8453, [row(40, true)], prices);

  assert.equal(split.deployedValueUsd, 40);
  assert.equal(split.chartDeployedValueUsd, null);
  assert.equal(split.basicValueUsd, 40);
});

test("the snapshot cards add the basic value that the persisted series leaves out", () => {
  assert.deepEqual(
    buildOverviewSnapshotMetrics({
      totalValueUsd: "150",
      deployedValueUsd: "100",
      idleValueUsd: "50",
      metadataJson: { governanceValueUsd: 10, basicValueUsd: 40 },
    }),
    { netPortfolioValueUsd: 200, deployedValueUsd: 140, idleValueUsd: 50 },
  );
  assert.deepEqual(buildOverviewSnapshotMetrics(null), {
    netPortfolioValueUsd: null,
    deployedValueUsd: null,
    idleValueUsd: null,
  });
});

test("the last chart day takes the live amounts of the basic pools that were fully read", () => {
  const withPool = (amount: number | null, pool: string) => ({
    ...(row(0, true) as object),
    primaryTokenAmount: amount,
    secondaryTokenAddress: USDC,
    secondaryTokenSymbol: "USDC",
    secondaryTokenAmount: amount,
    metadata: { isFullRange: true, poolAddress: pool },
  }) as never;

  const split = splitOverviewDeployedValues(8453, [row(100, false), withPool(20, "0xaa"), withPool(null, "0xbb")], prices);

  assert.deepEqual(split.lastDayTokenBalances, [{ tokenAddress: USDC, amount: 140 }]);
  assert.deepEqual(split.liveBasicPoolAddresses, ["0xaa"]);
});
