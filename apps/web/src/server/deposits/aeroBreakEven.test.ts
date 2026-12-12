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
  portfolioAeroBreakEven,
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

test("pending AERO sums the deposit's own AERO, emissions and fees, like the claimed AERO", () => {
  const result = pendingAero({
    pending: { items: [
      { kind: "emissions", tokenAddress: NEW_AERO, tokenSymbol: "AERO", amount: 2, shared: false },
      { kind: "fees", tokenAddress: NEW_AERO, tokenSymbol: "AERO", amount: 4, shared: false },
      { kind: "fees", tokenAddress: USDC, tokenSymbol: "USDC", amount: 9, shared: false },
    ], complete: true, asOf: "x", stale: false },
    positionReasonCodes: [],
    chainId: 8453,
  });
  assert.deepEqual(result, { amount: 6, reasonCodes: [] });
});

test("pending legacy AERO is the same token as AERO and is summed with it", () => {
  const result = pendingAero({
    pending: { items: [
      { kind: "fees", tokenAddress: LEGACY_AERO, tokenSymbol: "AERO", amount: 3, shared: false },
      { kind: "emissions", tokenAddress: NEW_AERO, tokenSymbol: "AERO", amount: 2, shared: false },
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

// Portfolio (FR-011, FR-012) -------------------------------------------------

const earnedRow = (overrides: Record<string, unknown> = {}) => ({
  claimedAero: 2000, heldAero: 1000, soldAero: 1000, soldProceedsUsd: 500, unpricedSoldAero: 0,
  lockedAero: 0, lockUnresolvedAero: 0, withdrawnAero: 0, withdrawnProceedsUsd: 0, unpricedWithdrawnAero: 0, bridgedAero: 0, unclassifiedAero: 0, reasonCodes: [] as string[], ...overrides,
});

test("the portfolio break-even is the IL left after sales over the AERO still held", () => {
  const first = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 200 });
  const second = computeAeroBreakEven({ ...base, ilUsd: -400, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const portfolio = portfolioAeroBreakEven({ blocks: [first, second], earned: earnedRow(), price: { priceUsd: 1, reasonCodes: [] } });
  assert.ok(portfolio);
  // FR-011: 1,200 to cover over 2,000 AERO earned.
  assert.equal(portfolio.averageBreakEvenPriceUsd, 0.6);
  // FR-012: 1,200 − 500 sold = 700 left, over 1,000 AERO held.
  assert.equal(portfolio.remainingToCoverUsd, 700);
  assert.equal(portfolio.breakEvenPriceUsd, 0.7);
  assert.equal(portfolio.status, "covered");
  assert.equal(portfolio.coverage, "full");
  assert.equal(portfolio.ilUsd, -1400);
  assert.deepEqual([portfolio.includedCount, portfolio.excludedCount], [2, 0]);
});

test("the spec example averages 1,000 AERO at 0.8 and 1,000 at 0.4 to 0.6", () => {
  const first = computeAeroBreakEven({ ...base, ilUsd: -800, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const second = computeAeroBreakEven({ ...base, ilUsd: -400, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const portfolio = portfolioAeroBreakEven({ blocks: [first, second], earned: earnedRow({ heldAero: 2000, soldAero: 0, soldProceedsUsd: 0 }), price: { priceUsd: 1, reasonCodes: [] } });
  assert.equal(portfolio?.averageBreakEvenPriceUsd, 0.6);
  assert.equal(portfolio?.breakEvenPriceUsd, 0.6);
});

test("deposits covered by other income lower the average with their surplus", () => {
  const loss = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const surplus = computeAeroBreakEven({ ...base, ilUsd: 100, aeroClaimed: 0, otherIncomeUsd: 100 });
  const portfolio = portfolioAeroBreakEven({ blocks: [loss, surplus], earned: earnedRow({ heldAero: 1000, soldAero: 0, soldProceedsUsd: 0 }), price: { priceUsd: 1, reasonCodes: [] } });
  assert.equal(portfolio?.remainingToCoverUsd, 800);
  assert.equal(portfolio?.breakEvenPriceUsd, 0.8);
});

test("sales that already paid the IL leave the portfolio covered", () => {
  const loss = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const portfolio = portfolioAeroBreakEven({ blocks: [loss], earned: earnedRow({ soldProceedsUsd: 1200, heldAero: 0 }), price: { priceUsd: 1, reasonCodes: [] } });
  assert.equal(portfolio?.status, "covered");
  assert.equal(portfolio?.breakEvenPriceUsd, null);
});

test("IL left with no AERO held is no_aero, with the uncovered amount", () => {
  const loss = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const portfolio = portfolioAeroBreakEven({ blocks: [loss], earned: earnedRow({ soldProceedsUsd: 300, heldAero: 0 }), price: { priceUsd: 1, reasonCodes: [] } });
  assert.equal(portfolio?.status, "no_aero");
  assert.equal(portfolio?.uncoveredUsd, 700);
});

test("pending AERO of open deposits can still be sold, so it counts with the held AERO", () => {
  const open = computeAeroBreakEven({ ...base, basis: "current", ilUsd: -1000, aeroClaimed: 0, aeroPending: 500, otherIncomeUsd: 0 });
  const portfolio = portfolioAeroBreakEven({ blocks: [open], earned: earnedRow({ heldAero: 500, soldAero: 0, soldProceedsUsd: 0 }), price: { priceUsd: 1, reasonCodes: [] } });
  assert.equal(portfolio?.pendingAero, 500);
  assert.equal(portfolio?.breakEvenPriceUsd, 1);
});

test("locked earned AERO keeps its break-even basis: it counts with the held AERO, at the current price", () => {
  const loss = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const portfolio = portfolioAeroBreakEven({
    blocks: [loss],
    earned: earnedRow({ claimedAero: 1000, heldAero: 200, lockedAero: 300, soldAero: 500, soldProceedsUsd: 250 }),
    price: { priceUsd: 1, reasonCodes: [] },
  });
  // 1,000 − 250 sold = 750 left, over 200 held + 300 locked.
  assert.equal(portfolio?.remainingToCoverUsd, 750);
  assert.equal(portfolio?.breakEvenPriceUsd, 1.5);
});

test("AERO withdrawn from the wallet counts as sold at its transfer-time price; the rest keeps its break-even", () => {
  // Deposit A earned 100 AERO and its impermanent loss needs 30 USD: break-even 0.3 per AERO.
  const loss = computeAeroBreakEven({ ...base, ilUsd: -30, aeroClaimed: 100, otherIncomeUsd: 0 });
  // 50 AERO are sent out of the wallet when AERO was worth 0.3: sold for 15, the 50 left still need 0.3.
  const atBreakEven = portfolioAeroBreakEven({
    blocks: [loss],
    earned: earnedRow({ claimedAero: 100, heldAero: 50, soldAero: 0, soldProceedsUsd: 0, withdrawnAero: 50, withdrawnProceedsUsd: 15 }),
    price: { priceUsd: 0.4, reasonCodes: [] },
  });
  assert.equal(atBreakEven?.remainingToCoverUsd, 15);
  assert.equal(atBreakEven?.breakEvenPriceUsd, 0.3);
  assert.equal(atBreakEven?.coverage, "full");
  // At another transfer-time price the sale counts at that price, as a swap does.
  const higher = portfolioAeroBreakEven({
    blocks: [loss],
    earned: earnedRow({ claimedAero: 100, heldAero: 50, soldAero: 0, soldProceedsUsd: 0, withdrawnAero: 50, withdrawnProceedsUsd: 25 }),
    price: { priceUsd: 0.4, reasonCodes: [] },
  });
  assert.ok(Math.abs((higher?.breakEvenPriceUsd ?? 0) - 0.1) < 1e-12);
});

test("a withdrawal with no stored price makes the figure partial and does not count as sold", () => {
  const loss = computeAeroBreakEven({ ...base, ilUsd: -30, aeroClaimed: 100, otherIncomeUsd: 0 });
  const portfolio = portfolioAeroBreakEven({
    blocks: [loss],
    earned: earnedRow({ claimedAero: 100, heldAero: 50, soldAero: 0, soldProceedsUsd: 0, unpricedWithdrawnAero: 50, reasonCodes: ["earned_aero_withdrawal_price_missing"] }),
    price: { priceUsd: 0.4, reasonCodes: [] },
  });
  assert.equal(portfolio?.coverage, "partial");
  assert.deepEqual(portfolio?.reasonCodes, ["earned_aero_withdrawal_price_missing"]);
  assert.equal(portfolio?.remainingToCoverUsd, 30);
  assert.equal(portfolio?.breakEvenPriceUsd, 0.6);
});

test("unclassified outflows make the figure partial", () => {
  const loss = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const portfolio = portfolioAeroBreakEven({
    blocks: [loss],
    earned: earnedRow({ heldAero: 1000, soldAero: 0, soldProceedsUsd: 0, reasonCodes: ["earned_aero_outflow_unclassified"] }),
    price: { priceUsd: 1, reasonCodes: [] },
  });
  assert.equal(portfolio?.coverage, "partial");
  assert.deepEqual(portfolio?.reasonCodes, ["earned_aero_outflow_unclassified"]);
  assert.equal(portfolio?.breakEvenPriceUsd, 1);
});

test("with deposits left out, sales and held AERO of every deposit cannot offset the rest: no sale-adjusted figure", () => {
  const loss = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const missing = computeAeroBreakEven({ ...base, ilUsd: null, reasonCodes: ["il_unavailable_multiple_exits"] });
  const portfolio = portfolioAeroBreakEven({
    blocks: [loss, missing],
    earned: earnedRow({ heldAero: 1000, soldAero: 500, soldProceedsUsd: 2000 }),
    price: { priceUsd: 1, reasonCodes: [] },
  });
  assert.equal(portfolio?.status, "unavailable");
  assert.equal(portfolio?.coverage, "partial");
  assert.deepEqual([portfolio?.includedCount, portfolio?.excludedCount], [1, 1]);
  assert.deepEqual(portfolio?.reasonCodes, ["il_unavailable_multiple_exits", "earned_aero_deposits_excluded"]);
  assert.equal(portfolio?.remainingToCoverUsd, null);
  assert.equal(portfolio?.breakEvenPriceUsd, null);
  // The FR-011 average uses the included deposits on both sides, so it stays.
  assert.equal(portfolio?.averageBreakEvenPriceUsd, 1);
});

test("without the earned AERO row, every deposit unavailable, or no price, there is no figure", () => {
  const loss = computeAeroBreakEven({ ...base, ilUsd: -1000, aeroClaimed: 1000, otherIncomeUsd: 0 });
  const missing = computeAeroBreakEven({ ...base, ilUsd: null, reasonCodes: ["il_unavailable_coverage"] });
  const price = { priceUsd: 1, reasonCodes: [] };
  assert.deepEqual(portfolioAeroBreakEven({ blocks: [loss], earned: null, price })?.reasonCodes, ["break_even_inputs_not_materialized"]);
  assert.equal(portfolioAeroBreakEven({ blocks: [loss], earned: null, price })?.status, "unavailable");
  assert.equal(portfolioAeroBreakEven({ blocks: [missing], earned: earnedRow(), price })?.status, "unavailable");
  const unpriced = portfolioAeroBreakEven({ blocks: [loss], earned: earnedRow(), price: { priceUsd: null, reasonCodes: ["aero_price_unavailable"] } });
  assert.equal(unpriced?.status, "unavailable");
  assert.equal(unpriced?.breakEvenPriceUsd, null);
  assert.equal(portfolioAeroBreakEven({ blocks: [], earned: earnedRow(), price }), null);
});
