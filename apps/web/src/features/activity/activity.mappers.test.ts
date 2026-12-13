import assert from "node:assert/strict";
import test from "node:test";

import { activityActionSegments, mapActivityResponseToViewModel } from "@/features/activity/activity.mappers";
import type { ActivityViewModel } from "@/features/activity/activity.types";

function response(overrides: Partial<ActivityViewModel> = {}): ActivityViewModel {
  return {
    screenKind: "ready",
    walletAddress: "0xABC0000000000000000000000000000000000000",
    chainId: 8453,
    analysis: { status: "ready", coverage: "full", coverageReasons: [] },
    summary: {
      totalEvents: 2,
      interpretedEvents: 1,
      totalValueUsd: "100.00",
      walletCapitalInUsd: "0.00",
      walletCapitalOutUsd: "0.00",
      protocolVolumeUsd: "100.00",
      excludedEvents: 1,
      unresolvedEvents: 0,
      coveragePercent: "50.0",
    },
    kpis: [],
    charts: {
      timeline: [],
      actionBreakdown: [],
      coverageBreakdown: [],
      surfaceBreakdown: [],
      movementBreakdown: [],
    },
    events: {
      rows: [
        { activityId: "old", chainId: 8453, walletAddress: "0xabc", occurredAt: "2026-05-15T00:00:00.000Z", txHash: null, externalTxUrl: null, action: "claim", actionLabelKey: "activity:actions.claim", surface: "rewards", surfaceLabelKey: "activity:surfaces.rewards", coverage: "full", confidence: "high", confidenceScore: 5, valueUsd: "1.00", primaryTokenAddress: null, primaryTokenSymbol: null, summary: "old", reasonCodes: [], movements: [], linkedEntities: [], metadata: {} },
        { activityId: "new", chainId: 8453, walletAddress: "0xabc", occurredAt: "2026-05-16T00:00:00.000Z", txHash: null, externalTxUrl: null, action: "claim", actionLabelKey: "activity:actions.claim", surface: "rewards", surfaceLabelKey: "activity:surfaces.rewards", coverage: "full", confidence: "high", confidenceScore: 5, valueUsd: "1.00", primaryTokenAddress: null, primaryTokenSymbol: null, summary: "new", reasonCodes: [], movements: [], linkedEntities: [], metadata: {} },
      ],
      pagination: { page: 1, pageSize: 25, totalRows: 2, totalPages: 1 },
    },
    selectedActivity: null,
    availableFilters: { actions: ["claim"], surfaces: ["rewards"], tokens: [] },
    activeChips: [],
    ...overrides,
  };
}

test("mapActivityResponseToViewModel normalizes wallet and preserves server row order", () => {
  const viewModel = mapActivityResponseToViewModel(response());
  assert.equal(viewModel.walletAddress, "0xabc0000000000000000000000000000000000000");
  assert.deepEqual(viewModel.events.rows.map((row) => row.activityId), ["old", "new"]);
});

test("the action donut and its legend list the same segments, and the rest of the actions add up to one more", () => {
  const breakdown = ["approval", "transfer", "swap", "claim", "stake", "withdraw", "unstake", "cash_in"]
    .map((id, index) => ({ id, labelKey: `activity:actions.${id}`, value: 80 - index * 10 }));

  const segments = activityActionSegments(breakdown, 6);

  assert.deepEqual(segments.map((segment) => [segment.id, segment.value, segment.colorIndex]), [
    ["approval", 80, 0], ["transfer", 70, 1], ["swap", 60, 2], ["claim", 50, 3], ["stake", 40, 4], ["other", 30 + 20 + 10, 5],
  ]);
  assert.equal(segments.reduce((sum, segment) => sum + segment.value, 0), breakdown.reduce((sum, entry) => sum + entry.value, 0));
});

test("the action donut keeps every action when they fit in its colors", () => {
  const breakdown = [{ id: "swap", labelKey: "activity:actions.swap", value: 3 }, { id: "claim", labelKey: "activity:actions.claim", value: 1 }];

  assert.deepEqual(activityActionSegments(breakdown, 6).map((segment) => segment.id), ["swap", "claim"]);
});
