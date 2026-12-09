import assert from "node:assert/strict";
import test from "node:test";

import { buildDistributionSliceComposition } from "@/server/overview/getRecentOverview";

test("the distribution carries the value of each asset of a position", () => {
  const composition = buildDistributionSliceComposition([{
    positionKey: "a",
    family: "manual_deposit",
    label: "A",
    valueUsd: 100,
    primaryTokenSymbol: "USDC",
    primaryTokenAddress: "0xaa",
    primaryTokenAmount: 60,
    primaryTokenValueUsd: 60,
    secondaryTokenSymbol: "WETH",
    secondaryTokenAddress: "0xbb",
    secondaryTokenAmount: 2,
    secondaryTokenValueUsd: 40,
    poolLabel: "USDC / WETH",
    metadata: {},
  }] as never, "manual_deposit");

  assert.deepEqual(composition?.[0].tokens.map((token) => token.valueUsd), [60, 40]);
});
