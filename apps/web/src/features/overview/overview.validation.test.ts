import assert from "node:assert/strict";
import test from "node:test";

import {
  getOverviewAnalysisAction,
  getOverviewNavigationItems,
  mapOverviewResponseToViewModel,
} from "@/features/overview/overview.mappers";
import type { OverviewViewModel } from "@/features/overview/overview.types";

function createOverviewViewModel(input: {
  analysisStatus: OverviewViewModel["analysis"]["status"];
  coverageStatus: OverviewViewModel["coverage"]["status"];
  coverageReasonCodes: OverviewViewModel["coverage"]["reasonCodes"];
}): OverviewViewModel {
  return {
    walletAddress: "0x0ECD939B7FCA4DC4A0675D8D28BAD12CEFAE0954",
    chainId: 8453,
    mode: "recent_view",
    selectedRange: "30d",
    analysis: {
      status: input.analysisStatus,
      runId: "run_123",
      mode: "incremental",
      stage: null,
      progressPct: 100,
      lastSuccessfulRunAt: "2026-05-24T12:00:00.000Z",
      lastUpdatedAt: "2026-05-24T12:05:00.000Z",
      lastError: null,
    },
    coverage: {
      status: input.coverageStatus,
      confidence: input.coverageStatus === "unknown" ? null : "high",
      reasonCodes: input.coverageReasonCodes,
      details: null,
    },
    summary: {
      source: "recent_provider_data",
      coverageStatus: input.coverageStatus,
      coverageReasonCodes: input.coverageReasonCodes,
      walletAddress: "0x0ECD939B7FCA4DC4A0675D8D28BAD12CEFAE0954",
      chainId: 8453,
      chainLabel: "Base",
      lastRefreshedAt: "2026-05-24T12:05:00.000Z",
      modeLabelKey: "overview:summary.mode.recent",
    },
    metrics: {
      source: "recent_provider_data",
      coverageStatus: input.coverageStatus,
      coverageReasonCodes: input.coverageReasonCodes,
      netPortfolioValueUsd: 1200,
      deployedValueUsd: 900,
      idleValueUsd: 300,
      changeOverSelectedPeriodPct: 1.5,
      estimatedRealizedRewardsUsd: 20,
      manualDepositsValueUsd: 400,
      automatedStrategiesValueUsd: 500,
      residualAttributedValueUsd: 0,
      governanceValueUsd: 300,
      exclusions: null,
    },
    chart: {
      source: "recent_provider_data",
      coverageStatus: input.coverageStatus,
      coverageReasonCodes: input.coverageReasonCodes,
      range: "30d",
      hasRewardMarkers: false,
      events: [],
      points: [
        {
          capturedAt: "2026-05-24T00:00:00.000Z",
          totalValueUsd: 1200,
          deployedValueUsd: 900,
          idleValueUsd: 300,
          rewardValueUsd: 20,
        },
        {
          capturedAt: "2026-05-23T00:00:00.000Z",
          totalValueUsd: 1150,
          deployedValueUsd: 850,
          idleValueUsd: 300,
          rewardValueUsd: 18,
        },
      ],
    },
    distribution: {
      source: "recent_provider_data",
      coverageStatus: input.coverageStatus,
      coverageReasonCodes: input.coverageReasonCodes,
      slices: [
        {
          dimension: "idle",
          label: "Idle",
          valueUsd: 300,
          coverageStatus: input.coverageStatus,
          composition: null,
        },
        {
          dimension: "manual_deposit",
          label: "Deposits",
          valueUsd: 900,
          coverageStatus: input.coverageStatus,
          composition: null,
        },
      ],
      exclusions: null,
    },
    assets: {
      source: "recent_provider_data",
      coverageStatus: input.coverageStatus,
      coverageReasonCodes: input.coverageReasonCodes,
      rows: [
        {
          tokenAddress: "0xabc",
          chainId: 8453,
          symbol: "AAA",
          name: "Token AAA",
          balance: "10",
          priceUsd: 2,
          valueUsd: 20,
          movement24hPct: null,
          movement7dPct: null,
          classification: "idle",
          priceConfidence: "high",
          trustStatus: "trusted",
          trustReasonCodes: ["hasReliablePrice", "hasReliablePrice"],
          isHiddenByDefault: false,
          classifierVersion: "v1",
        },
      ],
      hiddenSummary: null,
      defaultVisibleCount: 5,
    },
    protocolPositions: {
      source: "recent_provider_data",
      coverageStatus: input.coverageStatus === "recent" ? "full" : input.coverageStatus,
      coverageReasonCodes: input.coverageStatus === "partial" ? ["protocolValuationPartial"] : [],
      rows: [],
      summary: {
        totalCount: 0,
        familyCounts: {
          manualDeposit: 0,
          strategyExposure: 0,
          governanceLock: 0,
          stakedLp: 0,
        },
        hasPartialValuation: input.coverageStatus === "partial",
        hasShareLevelPositions: false,
        lastRefreshedAt: "2026-05-24T12:05:00.000Z",
      },
    },
    activity: {
      source: "recent_provider_data",
      coverageStatus: input.coverageStatus,
      coverageReasonCodes: input.coverageReasonCodes,
      items: [],
    },
  };
}

test("mapOverviewResponseToViewModel preserves full, partial, and unknown coverage states", () => {
  const cases = [
    {
      analysisStatus: "ready" as const,
      coverageStatus: "recent" as const,
      coverageReasonCodes: [] as const,
    },
    {
      analysisStatus: "ready" as const,
      coverageStatus: "partial" as const,
      coverageReasonCodes: ["providerPartial", "missingPrices", "providerPartial"] as const,
    },
    {
      analysisStatus: "not_analyzed" as const,
      coverageStatus: "unknown" as const,
      coverageReasonCodes: [] as const,
    },
  ];

  for (const testCase of cases) {
    const viewModel = mapOverviewResponseToViewModel(
      createOverviewViewModel({
        analysisStatus: testCase.analysisStatus,
        coverageStatus: testCase.coverageStatus,
        coverageReasonCodes: [...testCase.coverageReasonCodes],
      }),
    );

    assert.equal(viewModel.walletAddress, "0x0ecd939b7fca4dc4a0675d8d28bad12cefae0954");
    assert.equal(viewModel.analysis.status, testCase.analysisStatus);
    assert.equal(viewModel.coverage.status, testCase.coverageStatus);
    assert.deepEqual(
      viewModel.coverage.reasonCodes,
      Array.from(new Set(testCase.coverageReasonCodes)),
    );
    assert.equal(viewModel.summary.walletAddress, "0x0ecd939b7fca4dc4a0675d8d28bad12cefae0954");
    assert.deepEqual(
      viewModel.chart.points.map((point) => point.capturedAt),
      ["2026-05-23T00:00:00.000Z", "2026-05-24T00:00:00.000Z"],
    );
  }
});

test("overview navigation unlocks Pools once the analysis becomes ready", () => {
  const pendingItems = getOverviewNavigationItems("not_analyzed");
  const readyItems = getOverviewNavigationItems("ready");

  assert.equal(pendingItems[1]?.key, "pools");
  assert.equal(pendingItems[1]?.stateKey, "requiresAnalysis");
  assert.equal(pendingItems[1]?.disabled, true);

  assert.equal(readyItems[1]?.key, "pools");
  assert.equal(readyItems[1]?.stateKey, "active");
  assert.equal(readyItems[1]?.href, "/pools");
  assert.equal(readyItems[1]?.disabled, false);
});

test("overview analysis action is available for first run and reruns", () => {
  assert.deepEqual(getOverviewAnalysisAction("not_analyzed"), {
    visible: true,
    mode: "full_history",
    labelKey: "analysis:cta.start",
  });
  assert.deepEqual(getOverviewAnalysisAction("ready"), {
    visible: true,
    mode: "incremental",
    labelKey: "analysis:cta.startAgain",
  });
  assert.deepEqual(getOverviewAnalysisAction("running"), {
    visible: false,
    mode: null,
    labelKey: null,
  });
});
test("navigation shows one Positions item in place of Deposits and Strategies, with the same analysis gating", () => {
  const pending = getOverviewNavigationItems("not_analyzed");
  const ready = getOverviewNavigationItems("ready");
  const stale = getOverviewNavigationItems("stale");
  assert.deepEqual(ready.map((item) => item.key), ["overview", "pools", "positions", "rewards", "governance", "activity", "settings"]);
  assert.deepEqual(ready[2], {
    key: "positions",
    iconName: "deposits",
    labelKey: "navigation:items.positions",
    href: "/positions",
    stateKey: "active",
    disabled: false,
  });
  assert.equal(stale[2]?.href, "/positions");
  assert.equal(pending[2]?.href, undefined);
  assert.equal(pending[2]?.stateKey, "requiresAnalysis");
  assert.equal(pending[2]?.disabled, true);
});
