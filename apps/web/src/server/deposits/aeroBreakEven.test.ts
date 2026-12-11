import assert from "node:assert/strict";
import test from "node:test";

import {
  aggregateAeroBreakEven,
  applyAeroBreakEven,
  computeAeroBreakEven,
  liveAeroPrice,
  liveDepositAeroBreakEven,
  pendingAero,
  poolAeroBreakEven,
  type AeroBreakEvenInputs,
} from "./aeroBreakEven";
import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";

const NEW_AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const LEGACY_AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const WETH = "0x00000000000000000000000000000000000000aa";
const USDC = "0x00000000000000000000000000000000000000bb";

const base = { ilUsd: -1000, aeroClaimed: 1000, aeroPending: null, otherIncomeUsd: 200, rewardsUsd: 700, currentAeroPriceUsd: 1, basis: "realized" as const, reasonCodes: [] };

test("break-even is what the AERO must pay after other income, per AERO", () => {
  const block = computeAeroBreakEven(base);
  assert.equal(block.breakEvenPriceUsd, 0.8);
  assert.equal(block.status, "covered");
  assert.ok(Math.abs((block.marginPct ?? 0) - 0.25) < 1e-12);
  assert.deepEqual(block.aeroEarned, { claimed: 1000, pending: null, total: 1000, claimedIsLowerBound: false });
});

test("a current price below the break-even is not covered", () => {
  const block = computeAeroBreakEven({ ...base, currentAeroPriceUsd: 0.5 });
  assert.equal(block.status, "not_covered");
  assert.ok(Math.abs((block.marginPct ?? 0) + 0.375) < 1e-12);
});

test("a price equal to the break-even covers it", () => {
  assert.equal(computeAeroBreakEven({ ...base, currentAeroPriceUsd: 0.8 }).status, "covered");
});

test("no loss, or a loss other income already pays, needs no AERO price", () => {
  const gain = computeAeroBreakEven({ ...base, ilUsd: 50 });
  assert.equal(gain.status, "covered_by_other_income");
  assert.equal(gain.breakEvenPriceUsd, null);
  assert.equal(gain.marginPct, null);
  assert.equal(computeAeroBreakEven({ ...base, ilUsd: -200 }).status, "covered_by_other_income");
});

test("a loss left to cover without AERO is no_aero", () => {
  const block = computeAeroBreakEven({ ...base, aeroClaimed: 0 });
  assert.equal(block.status, "no_aero");
  assert.equal(block.breakEvenPriceUsd, null);
});

test("any missing input leaves the block unavailable, with no price", () => {
  for (const missing of [{ ilUsd: null }, { aeroClaimed: null }, { otherIncomeUsd: null }, { currentAeroPriceUsd: null }]) {
    const block = computeAeroBreakEven({ ...base, ...missing, reasonCodes: ["some_reason"] });
    assert.equal(block.status, "unavailable");
    assert.equal(block.breakEvenPriceUsd, null);
    assert.deepEqual(block.reasonCodes, ["some_reason"]);
  }
});

test("pending AERO adds to the claimed AERO", () => {
  const block = computeAeroBreakEven({ ...base, aeroClaimed: 600, aeroPending: 400, basis: "current" });
  assert.equal(block.breakEvenPriceUsd, 0.8);
  assert.deepEqual(block.aeroEarned, { claimed: 600, pending: 400, total: 1000, claimedIsLowerBound: false });
});

test("difference vs holding is the rewards plus the impermanent loss", () => {
  assert.equal(computeAeroBreakEven(base).differenceVsHoldingUsd, -300);
  assert.equal(computeAeroBreakEven({ ...base, ilUsd: null }).differenceVsHoldingUsd, null);
});

// Live price -----------------------------------------------------------------

function snapshot(overrides: Partial<LiveSnapshot> = {}): LiveSnapshot {
  return {
    chainId: 8453, walletAddress: "0x1", blockNumber: "1", blockTimestamp: null, capturedAt: "2026-12-11T00:00:00.000Z",
    positions: [], locks: [], coverage: "full", reasonCodes: [],
    tokenInfo: { [NEW_AERO]: { decimals: 18, price: { usd: 0.6, lastUpdatedAt: null } } },
    ...overrides,
  };
}

const ok = (snap: LiveSnapshot): LiveSnapshotResult => ({ status: "ok", source: "live", snapshot: snap, ageSeconds: 0 });

test("the current AERO price is the new AERO's live price", () => {
  assert.deepEqual(liveAeroPrice(ok(snapshot()), 8453), { priceUsd: 0.6, reasonCodes: [] });
});

test("a stale, missing or unread price is never used", () => {
  assert.deepEqual(liveAeroPrice({ status: "stale", source: "last_good", snapshot: snapshot(), ageSeconds: 9999, error: "x" }, 8453), { priceUsd: null, reasonCodes: ["aero_price_stale"] });
  assert.deepEqual(liveAeroPrice(ok(snapshot({ tokenInfo: {} })), 8453), { priceUsd: null, reasonCodes: ["aero_price_unavailable"] });
  assert.deepEqual(liveAeroPrice(null, 8453), { priceUsd: null, reasonCodes: ["aero_price_unavailable"] });
  assert.deepEqual(liveAeroPrice({ status: "unavailable", error: "x" }, 8453), { priceUsd: null, reasonCodes: ["aero_price_unavailable"] });
});

// Pending AERO ---------------------------------------------------------------

test("pending AERO sums the deposit's own AERO emissions, legacy and new", () => {
  const result = pendingAero({
    pending: { items: [
      { kind: "emissions", tokenAddress: LEGACY_AERO, tokenSymbol: "AERO", amount: 3, shared: false },
      { kind: "emissions", tokenAddress: NEW_AERO, tokenSymbol: "AERO", amount: 2, shared: false },
      { kind: "fees", tokenAddress: USDC, tokenSymbol: "USDC", amount: 9, shared: false },
    ], complete: true, asOf: "x", stale: false },
    positionReasonCodes: [],
    chainId: 8453,
  });
  assert.deepEqual(result, { amount: 5, reasonCodes: [] });
});

test("gauge AERO shared across positions is never split", () => {
  const shared = pendingAero({
    pending: { items: [{ kind: "emissions", tokenAddress: NEW_AERO, tokenSymbol: "AERO", amount: 7, shared: true }], complete: true, asOf: "x", stale: false },
    positionReasonCodes: [],
    chainId: 8453,
  });
  assert.deepEqual(shared, { amount: null, reasonCodes: ["earned_shared_across_gauge_positions"] });
  // The position itself says so even when the gauge total names no token.
  const flagged = pendingAero({
    pending: { items: [], complete: true, asOf: "x", stale: false },
    positionReasonCodes: ["earned_shared_across_gauge_positions"],
    chainId: 8453,
  });
  assert.deepEqual(flagged, { amount: null, reasonCodes: ["earned_shared_across_gauge_positions"] });
});

test("unread, incomplete, stale or unscaled pending AERO is unavailable", () => {
  const unavailable = { amount: null, reasonCodes: ["pending_aero_unavailable"] };
  assert.deepEqual(pendingAero({ pending: null, positionReasonCodes: [], chainId: 8453 }), unavailable);
  assert.deepEqual(pendingAero({ pending: { items: [], complete: false, asOf: "x", stale: false }, positionReasonCodes: [], chainId: 8453 }), unavailable);
  assert.deepEqual(pendingAero({ pending: { items: [], complete: true, asOf: "x", stale: true }, positionReasonCodes: [], chainId: 8453 }), unavailable);
  assert.deepEqual(pendingAero({
    pending: { items: [{ kind: "emissions", tokenAddress: NEW_AERO, tokenSymbol: null, amount: null, shared: false }], complete: true, asOf: "x", stale: false },
    positionReasonCodes: [],
    chainId: 8453,
  }), unavailable);
});

// Deposit at request time ---------------------------------------------------

const inputs = (overrides: Partial<AeroBreakEvenInputs> = {}): AeroBreakEvenInputs => ({
  ilUsd: -1000, ilReasonCodes: [], aeroClaimed: 1000, otherIncomeUsd: 200, reasonCodes: [], ...overrides,
});

const closedRow = (overrides: Record<string, unknown> = {}) => ({
  depositId: "8453:0xpm:1",
  poolId: "8453:0xpool",
  status: "closed" as const,
  coverageStatus: "full" as const,
  coverageReasonCodes: [] as string[],
  currentValueUsd: 0,
  totalRewardsUsd: 700,
  aeroBreakEvenInputs: inputs(),
  lifecycle: [],
  ...overrides,
});

test("a closed deposit uses its materialized IL and claimed AERO, labeled realized", () => {
  const block = liveDepositAeroBreakEven({ row: closedRow(), price: { priceUsd: 1, reasonCodes: [] }, pending: null });
  assert.equal(block.basis, "realized");
  assert.equal(block.status, "covered");
  assert.equal(block.breakEvenPriceUsd, 0.8);
  assert.equal(block.aeroEarned.pending, null);
});

test("a row materialized before this block is unavailable until analyzed again", () => {
  const block = liveDepositAeroBreakEven({ row: closedRow({ aeroBreakEvenInputs: undefined }), price: { priceUsd: 1, reasonCodes: [] }, pending: null });
  assert.equal(block.status, "unavailable");
  assert.deepEqual(block.reasonCodes, ["break_even_inputs_not_materialized"]);
});

test("a closed deposit without engine IL keeps the materialized reason codes", () => {
  const block = liveDepositAeroBreakEven({
    row: closedRow({ aeroBreakEvenInputs: inputs({ ilUsd: null, ilReasonCodes: ["il_unavailable_multiple_exits"] }) }),
    price: { priceUsd: 1, reasonCodes: [] },
    pending: null,
  });
  assert.equal(block.status, "unavailable");
  assert.deepEqual(block.reasonCodes, ["il_unavailable_multiple_exits"]);
});

const deposited = [{
  eventType: "mint_position",
  signedTokenDeltas: [
    { tokenAddress: WETH, direction: "out", amountFormatted: "1" },
    { tokenAddress: USDC, direction: "out", amountFormatted: "1000" },
  ],
}];

const openRow = (overrides: Record<string, unknown> = {}) => closedRow({
  status: "open_active",
  currentValueUsd: 2500,
  coverageReasonCodes: ["live_current_value"],
  aeroBreakEvenInputs: inputs({ ilUsd: null, ilReasonCodes: [] }),
  lifecycle: deposited,
  ...overrides,
});

const prices = { [WETH]: 2000, [USDC]: 1 };

test("an open deposit's IL is its live value against holding what was put in, at live prices", () => {
  const block = liveDepositAeroBreakEven({
    row: openRow(),
    price: { priceUsd: 1, reasonCodes: [] },
    pending: { amount: 500, reasonCodes: [] },
    livePrice: (token) => prices[token as keyof typeof prices] ?? null,
  });
  assert.equal(block.basis, "current");
  assert.equal(block.ilUsd, -500);
  assert.deepEqual(block.aeroEarned, { claimed: 1000, pending: 500, total: 1500, claimedIsLowerBound: false });
  // (500 - 200) / 1500
  assert.equal(block.breakEvenPriceUsd, 0.2);
});

test("an open deposit with a withdrawal, a transfer in or partial coverage has no IL", () => {
  const price = { priceUsd: 1, reasonCodes: [] };
  const pending = { amount: 0, reasonCodes: [] };
  const livePrice = (token: string) => prices[token as keyof typeof prices] ?? null;
  const withdrawn = liveDepositAeroBreakEven({ row: openRow({ lifecycle: [...deposited, { eventType: "decrease_liquidity", signedTokenDeltas: [] }] }), price, pending, livePrice });
  assert.equal(withdrawn.status, "unavailable");
  assert.deepEqual(withdrawn.reasonCodes, ["il_unavailable_partial_withdrawal"]);
  const transferred = liveDepositAeroBreakEven({ row: openRow({ lifecycle: [{ eventType: "transfer_in", signedTokenDeltas: [] }, ...deposited] }), price, pending, livePrice });
  assert.deepEqual(transferred.reasonCodes, ["il_unavailable_transfer_in"]);
  const partial = liveDepositAeroBreakEven({ row: openRow({ coverageStatus: "partial", coverageReasonCodes: ["live_value_unavailable"] }), price, pending, livePrice });
  assert.deepEqual(partial.reasonCodes, ["il_unavailable_coverage", "live_value_unavailable"]);
  const unpriced = liveDepositAeroBreakEven({ row: openRow(), price, pending, livePrice: () => null });
  assert.deepEqual(unpriced.reasonCodes, ["il_unavailable_hold_unpriced"]);
});

test("shared pending AERO leaves an open deposit unavailable, with the claimed AERO as a lower bound", () => {
  const block = liveDepositAeroBreakEven({
    row: openRow(),
    price: { priceUsd: 1, reasonCodes: [] },
    pending: { amount: null, reasonCodes: ["earned_shared_across_gauge_positions"] },
    livePrice: (token) => prices[token as keyof typeof prices] ?? null,
  });
  assert.equal(block.status, "unavailable");
  assert.deepEqual(block.reasonCodes, ["earned_shared_across_gauge_positions"]);
  assert.deepEqual(block.aeroEarned, { claimed: 1000, pending: null, total: null, claimedIsLowerBound: true });
  assert.equal(block.breakEvenPriceUsd, null);
});

test("a missing current price leaves the deposit unavailable", () => {
  const block = liveDepositAeroBreakEven({ row: closedRow(), price: { priceUsd: null, reasonCodes: ["aero_price_unavailable"] }, pending: null });
  assert.equal(block.status, "unavailable");
  assert.deepEqual(block.reasonCodes, ["aero_price_unavailable"]);
});

// Pool aggregate ------------------------------------------------------------

test("a pool sums its deposits and computes the break-even from the sums", () => {
  const first = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 200 });
  const second = computeAeroBreakEven({ ...base, ilUsd: -500, aeroClaimed: 500, otherIncomeUsd: 0, basis: "current", aeroPending: 500 });
  const pool = aggregateAeroBreakEven([first, second], { priceUsd: 1, reasonCodes: [] });
  assert.ok(pool);
  assert.equal(pool.ilUsd, -1500);
  assert.equal(pool.aeroEarned.total, 2000);
  assert.equal(pool.otherIncomeUsd, 200);
  assert.equal(pool.breakEvenPriceUsd, 0.65);
  assert.equal(pool.basis, "mixed");
  assert.equal(pool.includedCount, 2);
  assert.equal(pool.excludedCount, 0);
});

test("a pool with any unavailable deposit is unavailable, with its counts", () => {
  const first = computeAeroBreakEven(base);
  const second = computeAeroBreakEven({ ...base, ilUsd: null, reasonCodes: ["il_unavailable_multiple_exits"] });
  const pool = aggregateAeroBreakEven([first, second], { priceUsd: 1, reasonCodes: [] });
  assert.equal(pool?.status, "unavailable");
  assert.equal(pool?.breakEvenPriceUsd, null);
  assert.equal(pool?.ilUsd, null);
  assert.equal(pool?.includedCount, 1);
  assert.equal(pool?.excludedCount, 1);
  assert.deepEqual(pool?.reasonCodes, ["il_unavailable_multiple_exits"]);
});

test("a pool without manual deposits has no block", () => {
  assert.equal(aggregateAeroBreakEven([], { priceUsd: 1, reasonCodes: [] }), null);
});

// Rows at request time -------------------------------------------------------

test("applyAeroBreakEven gives every row its block from one live read", () => {
  const position = {
    chainId: 8453, positionManager: "0xPM", tokenId: "1", closed: false, reasonCodes: [] as string[],
    rewardToken: NEW_AERO, pendingEmissionsRaw: "500000000000000000000", pendingFees: null, token0: WETH, token1: USDC, gauge: "0xg",
  } as unknown as LiveSnapshot["positions"][number];
  const snap = snapshot({
    positions: [position],
    tokenInfo: {
      [NEW_AERO]: { decimals: 18, price: { usd: 1, lastUpdatedAt: null } },
      [WETH]: { decimals: 18, price: { usd: 2000, lastUpdatedAt: null } },
      [USDC]: { decimals: 6, price: { usd: 1, lastUpdatedAt: null } },
    },
  });
  const metadata = new Map([[NEW_AERO, { symbol: "AERO", decimals: 18 }]]);
  const [open, closed] = applyAeroBreakEven([openRow({ depositId: "8453:0xpm:1" }), closedRow({ depositId: "8453:0xpm:2" })], { result: ok(snap), chainId: 8453, metadata });
  assert.equal(open.aeroBreakEven.aeroEarned.pending, 500);
  assert.equal(open.aeroBreakEven.ilUsd, -500);
  assert.equal(open.aeroBreakEven.status, "covered");
  assert.equal(closed.aeroBreakEven.basis, "realized");
  assert.equal(closed.aeroBreakEven.breakEvenPriceUsd, 0.8);
});

test("applyAeroBreakEven never splits a gauge total shared by the deposit's position", () => {
  const position = {
    chainId: 8453, positionManager: "0xpm", tokenId: "1", closed: false, reasonCodes: ["earned_shared_across_gauge_positions"],
    rewardToken: NEW_AERO, pendingEmissionsRaw: null, pendingFees: null, token0: WETH, token1: USDC, gauge: "0xg",
  } as unknown as LiveSnapshot["positions"][number];
  const [open] = applyAeroBreakEven([openRow({ depositId: "8453:0xpm:1" })], { result: ok(snapshot({ positions: [position] })), chainId: 8453, metadata: new Map() });
  assert.equal(open.aeroBreakEven.status, "unavailable");
  assert.ok(open.aeroBreakEven.reasonCodes.includes("earned_shared_across_gauge_positions"));
  assert.equal(open.aeroBreakEven.aeroEarned.claimedIsLowerBound, true);
});

test("a pool's block aggregates its own manual deposits only", () => {
  const rows = [
    closedRow({ depositId: "8453:0xpm:1", poolId: "8453:0xpool" }),
    closedRow({ depositId: "8453:0xpm:2", poolId: "8453:0xpool", aeroBreakEvenInputs: inputs({ ilUsd: -500, aeroClaimed: 500, otherIncomeUsd: 0 }) }),
    closedRow({ depositId: "8453:0xpm:3", poolId: "8453:0xother", aeroBreakEvenInputs: inputs({ ilUsd: null, ilReasonCodes: ["il_unavailable_multiple_exits"] }) }),
  ];
  const pool = poolAeroBreakEven(rows, "8453:0xpool", { result: ok(snapshot()), chainId: 8453, metadata: new Map() });
  assert.equal(pool?.includedCount, 2);
  assert.equal(pool?.ilUsd, -1500);
  // (1500 - 200) / 1500 AERO, against AERO at 0.6.
  assert.ok(Math.abs((pool?.breakEvenPriceUsd ?? 0) - 1300 / 1500) < 1e-12);
  assert.equal(pool?.status, "not_covered");
  assert.equal(pool?.basis, "realized");
  assert.equal(poolAeroBreakEven(rows, "8453:0xnone", { result: ok(snapshot()), chainId: 8453, metadata: new Map() }), null);
});
