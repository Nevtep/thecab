import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCapitalAllocationStatusBadges,
  buildDistributionCompositionBreakdown,
  getDistributionSliceLabel,
} from "@/features/overview/capitalAllocation.utils";
import type { OverviewViewModel } from "@/features/overview/overview.types";

function createDistribution(input: {
  source: OverviewViewModel["distribution"]["source"];
  coverageStatus: OverviewViewModel["distribution"]["coverageStatus"];
  coverageReasonCodes: OverviewViewModel["distribution"]["coverageReasonCodes"];
}): OverviewViewModel["distribution"] {
  return {
    source: input.source,
    coverageStatus: input.coverageStatus,
    coverageReasonCodes: input.coverageReasonCodes,
    slices: [
      {
        dimension: "staked_lp",
        label: "LP",
        valueUsd: 100,
        coverageStatus: input.coverageStatus,
        composition: null,
      },
    ],
    exclusions: null,
  };
}

function translate(key: string) {
  return key;
}

function createAssetRow(
  input: Partial<OverviewViewModel["assets"]["rows"][number]>,
): OverviewViewModel["assets"]["rows"][number] {
  return {
    tokenAddress: null,
    chainId: 8453,
    symbol: "UNKNOWN",
    name: null,
    balance: "0",
    priceUsd: null,
    valueUsd: null,
    movement24hPct: null,
    movement7dPct: null,
    classification: "idle",
    priceConfidence: null,
    trustStatus: "unknown",
    trustReasonCodes: [],
    isHiddenByDefault: false,
    classifierVersion: null,
    ...input,
  };
}

test("buildCapitalAllocationStatusBadges omits historical pending when analysis is not pending", () => {
  const badges = buildCapitalAllocationStatusBadges(
    createDistribution({
      source: "recent_provider_data",
      coverageStatus: "recent",
      coverageReasonCodes: [],
    }),
    translate,
  );

  assert.deepEqual(
    badges.map((badge) => badge.key),
    ["coverage-recent"],
  );
});

test("buildCapitalAllocationStatusBadges shows historical pending only when analysisPending is present", () => {
  const badges = buildCapitalAllocationStatusBadges(
    createDistribution({
      source: "recent_provider_data",
      coverageStatus: "partial",
      coverageReasonCodes: ["analysisPending"],
    }),
    translate,
  );

  assert.deepEqual(
    badges.map((badge) => badge.key),
    ["coverage-partial", "source-pending"],
  );
});

test("buildCapitalAllocationStatusBadges keeps fallback badge when using partial fallback source", () => {
  const badges = buildCapitalAllocationStatusBadges(
    createDistribution({
      source: "partial_fallback",
      coverageStatus: "partial",
      coverageReasonCodes: ["providerPartial"],
    }),
    translate,
  );

  assert.deepEqual(
    badges.map((badge) => badge.key),
    ["coverage-partial", "source-fallback"],
  );
});

test("buildDistributionCompositionBreakdown prices wrapped LP composition by token address", () => {
  const wethAddress = "0x4200000000000000000000000000000000000006";
  const slice: OverviewViewModel["distribution"]["slices"][number] = {
    dimension: "staked_lp",
    label: "LP",
    valueUsd: 3_000,
    coverageStatus: "partial",
    composition: [
      {
        positionKey: "lp-1",
        label: "WETH / cbBTC",
        valueUsd: 3_000,
        tokens: [
          {
            symbol: "WETH",
            tokenAddress: wethAddress,
            amount: 1.5,
          },
        ],
      },
    ],
  };

  const breakdown = buildDistributionCompositionBreakdown(slice, [
    createAssetRow({
      tokenAddress: wethAddress,
      symbol: "ETH",
      priceUsd: 2_000,
    }),
  ]);

  assert.equal(breakdown?.usesEstimatedValue, true);
  assert.equal(breakdown?.tokens[0]?.symbol, "WETH");
  assert.equal(breakdown?.tokens[0]?.tokenAddress, wethAddress);
  assert.equal(breakdown?.tokens[0]?.estimatedValueUsd, 3_000);
});

test("an asset takes the value its position was priced with, even with no idle balance of it", () => {
  const breakdown = buildDistributionCompositionBreakdown(
    {
      dimension: "manual_deposit",
      label: "Manual deposits",
      valueUsd: 130,
      coverageStatus: "recent",
      composition: [
        { positionKey: "a", label: "A", valueUsd: 100, tokens: [{ symbol: "USDC", tokenAddress: "0xaa", amount: 60, valueUsd: 60 }, { symbol: "WETH", tokenAddress: "0xbb", amount: 2, valueUsd: 40 }] },
        { positionKey: "b", label: "B", valueUsd: 30, tokens: [{ symbol: "USDC", tokenAddress: "0xaa", amount: 30, valueUsd: 30 }] },
      ],
    },
    [],
  );

  assert.deepEqual(
    breakdown?.tokens.map((token) => [token.symbol, token.estimatedValueUsd]),
    [["USDC", 90], ["WETH", 40]],
  );
});

test("a token with an address is never priced by another token that shares its symbol", () => {
  const breakdown = buildDistributionCompositionBreakdown(
    { composition: [{ tokens: [{ symbol: "WETH", tokenAddress: "0xaaa", amount: 2, valueUsd: null }] }] } as never,
    [{ symbol: "WETH", tokenAddress: "0xbbb", priceUsd: 1 }] as never,
  );

  assert.equal(breakdown!.tokens[0]!.estimatedValueUsd, null);
});

test("deployed positions without a breakdown are not labelled as automated strategies", () => {
  const translate = (key: string) => `t(${key})`;
  const slice = { dimension: "deployed", label: "Deployed positions", valueUsd: 1, coverageStatus: "partial", composition: null } as OverviewViewModel["distribution"]["slices"][number];

  assert.equal(getDistributionSliceLabel(slice, translate), "t(distribution.slices.deployedPositions)");
});
