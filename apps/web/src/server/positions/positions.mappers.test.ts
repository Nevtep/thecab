import assert from "node:assert/strict";
import test from "node:test";

import { computeAeroBreakEven } from "@/server/deposits/aeroBreakEven";
import { DEPOSIT_ID, depositRow, lifecycleEvent, strategyRow } from "@/server/positions/__fixtures__/positionRows";
import { depositToPosition, strategyToPosition } from "@/server/positions/positions.mappers";

test("a deposit maps one to one into the position model with its chain-scoped key", () => {
  const position = depositToPosition(depositRow(), 8453);
  assert.equal(position.positionKey, `deposit:${DEPOSIT_ID}`);
  assert.equal(position.kind, "deposit");
  assert.equal(position.chainId, 8453);
  assert.equal(position.label, "WETH / USDC · CL · 100 #1001");
  assert.equal(position.poolMappingStatus, "confirmed");
  assert.equal(position.protocol, null);
  assert.equal(position.references.tokenId, "1001");
  assert.equal(position.status, "open_in_range");
  assert.equal(position.netCapitalUsd, 800);
  assert.equal(position.currentValueUsd, 1100);
  assert.equal(position.closedValueUsd, null);
  assert.equal(position.currentValueAsOf, "2026-12-10T00:00:00.000Z");
  assert.equal(position.totalRewardsUsd, 50);
  assert.equal(position.realizedPnlUsd, 10);
  assert.equal(position.unrealizedPnlUsd, 90);
  assert.equal(position.totalReturnUsd, 150);
  assert.equal(position.totalReturnPct, 0.15);
  assert.equal(position.estimatedAnnualizedReturnPct, 0.3);
  assert.deepEqual(position.impermanentLossUsd, { status: "available", value: -40 });
  assert.deepEqual(position.differenceVsHoldingUsd, { status: "available", value: 10 });
  assert.equal(position.aeroBreakEven.status, "not_covered");
  assert.equal(position.coverageStatus, "full");
  assert.equal(position.confidence, "high");
});

test("deposit statuses map to the shared set and a closed deposit shows its closed value", () => {
  assert.equal(depositToPosition(depositRow({ status: "open_out_of_range" }), 8453).status, "open_out_of_range");
  const closed = depositToPosition(depositRow({ status: "closed", closedAt: "2026-06-01T00:00:00.000Z", currentValueUsd: 900 }), 8453);
  assert.equal(closed.status, "closed");
  assert.equal(closed.currentValueUsd, null);
  assert.equal(closed.closedValueUsd, 900);
  assert.equal(closed.closedAt, "2026-06-01T00:00:00.000Z");
});

test("a deposit whose return is not evidenced leaves the total return unavailable", () => {
  const position = depositToPosition(depositRow({ totalReturnPct: null }), 8453);
  assert.equal(position.totalReturnUsd, null);
});

test("range share: formula unverified in range, 0% out of range, not applicable when closed, basic or strategy", () => {
  assert.deepEqual(depositToPosition(depositRow(), 8453).rangeShare, {
    status: "unavailable",
    pct: null,
    reasonCodes: ["range_share_formula_unverified"],
  });
  assert.deepEqual(depositToPosition(depositRow({ status: "open_out_of_range", isInRange: false }), 8453).rangeShare, {
    status: "available",
    pct: 0,
    outOfRange: true,
  });
  assert.deepEqual(depositToPosition(depositRow({ status: "closed" }), 8453).rangeShare, { status: "not_applicable", pct: null });
  assert.deepEqual(depositToPosition(depositRow({ poolKind: "basic_volatile" }), 8453).rangeShare, { status: "not_applicable", pct: null });
  assert.deepEqual(strategyToPosition(strategyRow(), 8453).rangeShare, { status: "not_applicable", pct: null });
});

test("status badge applies to open concentrated deposits only", () => {
  assert.equal(depositToPosition(depositRow(), 8453).statusBadge, "applicable");
  assert.equal(depositToPosition(depositRow({ status: "open_out_of_range" }), 8453).statusBadge, "applicable");
  assert.equal(depositToPosition(depositRow({ status: "closed" }), 8453).statusBadge, "not_applicable");
  assert.equal(depositToPosition(depositRow({ poolKind: "basic_stable" }), 8453).statusBadge, "not_applicable");
  assert.equal(strategyToPosition(strategyRow(), 8453).statusBadge, "not_applicable");
});

test("deposit asset and capital break-even stay unavailable until spec 018 FR-014 and FR-015 ship", () => {
  const position = depositToPosition(depositRow(), 8453);
  assert.deepEqual(position.assetBreakEvenPriceUsd, { status: "unavailable", value: null, reasonCodes: ["break_even_price_not_implemented"] });
  assert.deepEqual(position.capitalBreakEvenPriceUsd, { status: "unavailable", value: null, reasonCodes: ["break_even_price_not_implemented"] });
});

test("a deposit without an impermanent loss shows no difference vs holding", () => {
  const position = depositToPosition(depositRow({
    aeroBreakEven: computeAeroBreakEven({
      basis: "current",
      ilUsd: null,
      aeroClaimed: 10,
      aeroPending: 0,
      otherIncomeUsd: 5,
      rewardsUsd: 50,
      currentAeroPriceUsd: 1,
      reasonCodes: ["il_unavailable_transfer_in"],
    }),
  }), 8453);
  assert.deepEqual(position.impermanentLossUsd, { status: "unavailable", value: null, reasonCodes: ["il_unavailable_transfer_in"] });
  assert.deepEqual(position.differenceVsHoldingUsd, { status: "unavailable", value: null, reasonCodes: ["il_unavailable_transfer_in"] });
});

test("a strategy maps one to one, keeps null fields unavailable and its key carries the chain", () => {
  const position = strategyToPosition(strategyRow(), 8453);
  assert.equal(position.positionKey, "strategy:8453:exposure-1");
  assert.equal(position.kind, "strategy");
  assert.equal(position.label, "Mellow WETH / USDC");
  assert.equal(position.protocol, "mellow");
  assert.equal(position.poolLabel, "WETH / USDC · Aerodrome (legacy)");
  assert.equal(position.poolMappingStatus, "inferred");
  assert.equal(position.status, "open");
  assert.equal(position.netCapitalUsd, 550);
  assert.equal(position.currentValueUsd, 500);
  assert.equal(position.closedValueUsd, null);
  assert.equal(position.totalRewardsUsd, 20);
  assert.equal(position.realizedPnlUsd, null);
  assert.equal(position.unrealizedPnlUsd, null);
  assert.equal(position.totalReturnUsd, -30);
  assert.equal(position.estimatedAnnualizedReturnPct, null);
  assert.equal(position.coverageStatus, "share_level");
  assert.equal(position.confidence, "medium");
  assert.deepEqual(position.references.strategyExposureId, "exposure-1");
  assert.equal(position.openedAt, "2026-02-01T00:00:00.000Z");
  assert.equal(position.closedAt, null);
});

test("a closed strategy shows its close value and the date of its last exit", () => {
  const position = strategyToPosition(strategyRow({
    status: "closed",
    currentEstimatedValueUsd: null,
    closeValueUsd: 580,
    lifecycle: [
      lifecycleEvent("strategy_deposit", "2026-02-01T00:00:00.000Z", 0),
      lifecycleEvent("strategy_share_redeem", "2026-04-01T00:00:00.000Z", 1),
      lifecycleEvent("strategy_claim", "2026-05-01T00:00:00.000Z", 2),
    ],
  }), 8453);
  assert.equal(position.status, "closed");
  assert.equal(position.currentValueUsd, null);
  assert.equal(position.closedValueUsd, 580);
  assert.equal(position.closedAt, "2026-04-01T00:00:00.000Z");
  assert.equal(strategyToPosition(strategyRow({ status: "unknown" }), 8453).status, "unknown");
});

test("strategy spec 018 blocks are unavailable with the strategy reason codes, never a value", () => {
  const position = strategyToPosition(strategyRow(), 8453);
  assert.equal(position.aeroBreakEven.status, "unavailable");
  assert.equal(position.aeroBreakEven.breakEvenPriceUsd, null);
  assert.equal(position.aeroBreakEven.rewardsUsd, 20);
  assert.equal(position.aeroBreakEven.differenceVsHoldingUsd, null);
  assert.deepEqual(position.aeroBreakEven.reasonCodes, ["strategy_il_not_computed"]);
  assert.deepEqual(position.impermanentLossUsd, { status: "unavailable", value: null, reasonCodes: ["strategy_il_not_computed"] });
  assert.deepEqual(position.differenceVsHoldingUsd, { status: "unavailable", value: null, reasonCodes: ["strategy_il_not_computed"] });
  assert.deepEqual(position.assetBreakEvenPriceUsd, { status: "unavailable", value: null, reasonCodes: ["strategy_il_not_computed"] });
  assert.deepEqual(position.capitalBreakEvenPriceUsd, { status: "unavailable", value: null, reasonCodes: ["strategy_composition_not_reconstructed"] });
});

test("a strategy whose share cost is unknown keeps its net capital unavailable instead of an incomplete basis", () => {
  const unknown = strategyToPosition(strategyRow({ coverageReasonCodes: ["share_level_only", "strategy_share_cost_unknown"] }), 8453);
  assert.equal(unknown.netCapitalUsd, null);
  // A known cost still subtracts withdrawals from deposits.
  assert.equal(strategyToPosition(strategyRow(), 8453).netCapitalUsd, 550);
});
