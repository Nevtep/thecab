import { knownValueChangeUsd } from "@/server/deposits/depositReturn";
import assert from "node:assert/strict";
import test from "node:test";

import { applyLiveDepositValues, applyLivePoolValues } from "./overlay";

const PM = "0x00000000000000000000000000000000000000f1";
const OTHER_PM = "0x00000000000000000000000000000000000000f2";
const CAPTURED = "2026-12-06T10:00:00.000Z";

const row = (over: Record<string, unknown> = {}) =>
  ({
    depositId: `8453:${PM}:1`,
    tokenId: "1",
    status: "open_active",
    currentValueUsd: 100,
    unrealizedPnlUsd: 10,
    totalReturnUsd: 12,
    isInRange: true,
    coverageStatus: "full",
    coverageReasonCodes: [],
    coveredEndDayUtc: "2026-12-01",
    ...over,
  }) as unknown as import("@/server/deposits/deposits.types").DepositSummaryView;

const live = (principalUsd: number | null, over: Record<string, unknown> = {}) => ({
  chainId: 8453,
  positionManager: PM,
  tokenId: "1",
  closed: false,
  inRange: false,
  valuation: { principalUsd },
  ...over,
});

const result = (positions: unknown[], status: "ok" | "stale" = "ok") =>
  ({ status, snapshot: { positions, capturedAt: CAPTURED } }) as never;

test("overlays value, range and open status without touching accounting", () => {
  const [out] = applyLiveDepositValues([row()], result([live(130)]));
  assert.equal(out.currentValueUsd, 130);
  assert.equal(out.unrealizedPnlUsd, 10);
  assert.equal(out.totalReturnUsd, 12);
  assert.equal(out.isInRange, false);
  assert.equal(out.status, "open_out_of_range");
  assert.equal(out.currentValueAsOf, CAPTURED);
  assert.deepEqual(out.coverageReasonCodes, ["live_current_value"]);
});

test("the same tokenId under another position manager does not match", () => {
  const [out] = applyLiveDepositValues([row()], result([live(130, { positionManager: OTHER_PM })]));
  assert.equal(out.currentValueUsd, 100);
  // The read was complete, so the deposit's own token is not held.
  assert.deepEqual(out.coverageReasonCodes, ["live_value_unavailable", "live_position_not_held"]);
});

test("range applies even when the price is missing", () => {
  const [out] = applyLiveDepositValues([row()], result([live(null)]));
  assert.equal(out.currentValueUsd, 100);
  assert.equal(out.status, "open_out_of_range");
  assert.equal(out.coverageStatus, "partial");
  assert.equal(out.currentValueAsOf, "2026-12-01");
});

test("a stale snapshot is partial and keeps its capture time", () => {
  const [out] = applyLiveDepositValues([row()], result([live(130)], "stale"));
  assert.equal(out.coverageStatus, "partial");
  assert.equal(out.currentValueAsOf, CAPTURED);
  assert.deepEqual(out.coverageReasonCodes, ["live_value_stale"]);
});

test("without a live read open rows are flagged and closed rows are untouched", () => {
  const closed = row({ status: "closed" });
  const [open, same] = applyLiveDepositValues([row(), closed], { status: "unavailable", error: "x" });
  assert.deepEqual(open.coverageReasonCodes, ["live_value_unavailable"]);
  assert.equal(same, closed);
});

const BASIC_POOL = "0x00000000000000000000000000000000000000b1";
const basicSnapshot = (reasonCodes: string[] = []) =>
  ({
    status: "ok",
    snapshot: {
      chainId: 8453,
      positions: [],
      capturedAt: CAPTURED,
      reasonCodes,
      basicPositions: [{ pool: BASIC_POOL, token0: "0xa", token1: "0xb", amount0Raw: "2000000", amount1Raw: "3000000" }],
      tokenInfo: { "0xa": { decimals: 6, price: { usd: 10 } }, "0xb": { decimals: 6, price: { usd: 1 } } },
    },
  }) as never;

test("an open basic deposit takes its live value from the wallet's pool shares, in any episode", () => {
  const [first, second] = applyLiveDepositValues(
    [row({ depositId: `8453:basic_amm:${BASIC_POOL}`, tokenId: null }), row({ depositId: `8453:basic_amm:${BASIC_POOL}:2`, tokenId: null })],
    basicSnapshot(),
  );
  assert.equal(first.currentValueUsd, 23);
  assert.equal(second.currentValueUsd, 23);
  assert.equal(first.status, "open_active");
  assert.equal(first.currentValueAsOf, CAPTURED);
});

test("an open deposit's value change and its reward return stay apart", () => {
  const accounted = row({
    capitalEnteredUsd: 120, capitalWithdrawnUsd: 0, totalRewardsUsd: 12, realizedPnlUsd: 0, unrealizedPnlUsd: 0, totalReturnUsd: 12,
    averageCapitalUsd: 120, investedDays: 73, estimatedAnnualizedReturnPct: 0.5,
  });
  const [out] = applyLiveDepositValues([accounted], result([live(90)]));
  assert.equal(out.unrealizedPnlUsd, -30);
  assert.equal(out.totalReturnUsd, -18);
  assert.equal(out.totalReturnPct, 0.1);
  assert.equal(out.estimatedAnnualizedReturnPct, 0.5);
});

test("a live return is annualized over the time up to the live read", () => {
  const [out] = applyLiveDepositValues([row({
    openedAt: "2026-11-25T10:00:00.000Z", capitalEnteredUsd: 1000, capitalWithdrawnUsd: 0, totalRewardsUsd: 10, realizedPnlUsd: 0,
    averageCapitalUsd: 1000, investedDays: 1, lifecycle: [],
  })], result([live(1000)]));

  assert.ok(Math.abs(out!.estimatedAnnualizedReturnPct! - (10 * 365) / (1000 * 11)) < 1e-9);
});

test("an open deposit without a live value keeps its reward return and has no value change", () => {
  const [row] = applyLiveDepositValues([{
    depositId: "1", status: "open_active", totalReturnPct: 0.05, coverageStatus: "full", coverageReasonCodes: [], coveredEndDayUtc: "2026-01-01",
  } as unknown as Parameters<typeof applyLiveDepositValues>[0][number]], null);

  assert.equal(row!.totalReturnPct, 0.05);
  assert.equal(knownValueChangeUsd(row!), null);
});

test("one live read gives a position the same value in Deposits and in Pools", () => {
  const pool = "0x00000000000000000000000000000000000000a1";
  const read = result([
    live(130, { pool, valuation: { principalUsd: 130 } }),
    live(70, { tokenId: "2", pool, valuation: { principalUsd: 70 } }),
  ]);
  (read as { snapshot: { reasonCodes: string[] } }).snapshot.reasonCodes = [];
  const rows = [row(), row({ depositId: `8453:${PM}:2`, tokenId: "2" })];

  const deposits = applyLiveDepositValues(rows, read);
  const [poolRow] = applyLivePoolValues([{
    poolAddress: pool, currentManualValueUsd: 1, currentStrategyValueUsd: 0, currentResidualValueUsd: 55,
    currentAttributedValueUsd: 1, coverageStatus: "full", coverageReasonCodes: [], status: "active", isInRange: true,
    positions: { manualDeposits: rows.map((entry) => ({ depositId: entry.depositId, status: entry.status, valueUsd: 1 })), automatedStrategies: [] },
  } as never], read) as unknown as Array<{ currentAttributedValueUsd: number; positions: { manualDeposits: Array<{ valueUsd: number }> } }>;

  assert.deepEqual(poolRow.positions.manualDeposits.map((entry) => entry.valueUsd), deposits.map((entry) => entry.currentValueUsd));
  assert.equal(poolRow.currentAttributedValueUsd, 200);
});

test("an open deposit a complete live read does not find is flagged as no longer held, with its last analyzed value dated", () => {
  // Evidence 2026-12-10: tokens 71663333 and 71663509 are burned on-chain while the stored history ends on 2026-06-02.
  const complete = { status: "ok", snapshot: { positions: [], capturedAt: CAPTURED, reasonCodes: [] } } as never;
  const [out] = applyLiveDepositValues([row()], complete);
  assert.equal(out.currentValueUsd, 100);
  assert.equal(out.coverageStatus, "partial");
  assert.equal(out.currentValueAsOf, "2026-12-01");
  assert.deepEqual(out.coverageReasonCodes, ["live_value_unavailable", "live_position_not_held"]);

  // A read that may have missed positions says nothing about ownership.
  const partial = { status: "ok", snapshot: { positions: [], capturedAt: CAPTURED, reasonCodes: ["staked_enumeration_incomplete:aero"] } } as never;
  assert.deepEqual(applyLiveDepositValues([row()], partial)[0].coverageReasonCodes, ["live_value_unavailable"]);
  assert.deepEqual(applyLiveDepositValues([row()], null)[0].coverageReasonCodes, ["live_value_unavailable"]);
});

test("only a fresh read of every held position can say a deposit is no longer held", () => {
  const read = (positions: unknown[], status: "ok" | "stale" = "ok") =>
    ({ status, snapshot: { positions, capturedAt: CAPTURED, reasonCodes: [] } }) as never;
  const reasons = (input: never) => applyLiveDepositValues([row()], input)[0].coverageReasonCodes;
  // A zero-liquidity NFT is still the wallet's: it is held, just not valued.
  assert.deepEqual(reasons(read([live(0, { closed: true })])), ["live_value_unavailable"]);
  // A last-good copy may predate the deposit: it cannot prove an exit.
  assert.deepEqual(reasons(read([], "stale")), ["live_value_unavailable"]);
});
