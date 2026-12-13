/** Spec 018 FR-014 (asset break-even price) and FR-015 (capital break-even price). */
import assert from "node:assert/strict";
import test from "node:test";

import {
  aggregateAssetBreakEven,
  breakEvenPriceFigure,
  capitalRewardsUsd,
  computeAssetBreakEven,
  computeClosedCapitalBreakEven,
  computeOpenCapitalBreakEven,
  solveOpenPositionPrice,
  type PositionBreakEvenInputs,
} from "./positionBreakEven";

const VOL = "0x00000000000000000000000000000000000000aa";
const noFate = { soldAero: 0, soldProceedsUsd: 0, heldAero: 0, lockedAero: 0, unresolvedAero: 0, reasonCodes: [] };

const inputs = (overrides: Partial<PositionBreakEvenInputs> = {}): PositionBreakEvenInputs => ({
  stableAddress: "0xs", volatileAddress: VOL, entryUsd: 10_000,
  withdrawn: { stableUsd: 2_000, volatile: 4 }, hodl: { stableUsd: 5_000, volatile: 1.5 },
  reasonCodes: [], assetReasonCodes: [], earnedAero: noFate, ...overrides,
});

// FR-014 ------------------------------------------------------------------------------

test("asset break-even: the price where the withdrawn basket plus rewards equals the HODL basket", () => {
  // p* = (5000 − 2000 − 500) / (4 − 1.5) = 1000. The deposit holds more volatile, so it is ahead above p*.
  const view = computeAssetBreakEven({ inputs: inputs(), rewardsUsd: 500, currentPriceUsd: 1_200, priceReasonCodes: [] });
  assert.equal(view.breakEvenPriceUsd, 1_000);
  assert.equal(view.direction, "ahead_above");
  assert.equal(view.status, "ahead");
  // At 1200: 2000 + 4800 + 500 − 5000 − 1800 = 500.
  assert.equal(view.differenceAtCurrentUsd, 500);
  assert.ok(Math.abs((view.marginPct ?? 0) - 0.2) < 1e-12);
});

test("asset break-even: a deposit with less volatile than HODL is ahead below p*", () => {
  const view = computeAssetBreakEven({
    inputs: inputs({ withdrawn: { stableUsd: 9_000, volatile: 0.5 }, hodl: { stableUsd: 5_000, volatile: 1.5 } }),
    rewardsUsd: 500, currentPriceUsd: 3_000, priceReasonCodes: [],
  });
  // p* = (5000 − 9000 − 500) / (0.5 − 1.5) = 4500; ahead below it, and 3000 is below.
  assert.equal(view.breakEvenPriceUsd, 4_500);
  assert.equal(view.direction, "ahead_below");
  assert.equal(view.status, "ahead");
  assert.equal(view.differenceAtCurrentUsd, 9_000 + 1_500 + 500 - 5_000 - 4_500);
});

test("asset break-even: equal volatile quantities do not depend on the price", () => {
  const view = computeAssetBreakEven({
    inputs: inputs({ withdrawn: { stableUsd: 2_000, volatile: 1.5 } }), rewardsUsd: 100, currentPriceUsd: 1_200, priceReasonCodes: [],
  });
  assert.equal(view.status, "not_price_dependent");
  assert.equal(view.breakEvenPriceUsd, null);
  assert.equal(view.differenceAtCurrentUsd, 2_000 + 100 - 5_000);
});

test("asset break-even: a price at or below zero cannot happen, so it is unreachable", () => {
  const view = computeAssetBreakEven({ inputs: inputs(), rewardsUsd: 4_000, currentPriceUsd: 1_200, priceReasonCodes: [] });
  // (5000 − 2000 − 4000) / 2.5 < 0.
  assert.equal(view.status, "unreachable");
  assert.equal(view.breakEvenPriceUsd, null);
});

test("asset break-even: no basket, no price or no rewards leaves it unavailable with its reasons", () => {
  const noBasket = computeAssetBreakEven({ inputs: inputs({ hodl: null, assetReasonCodes: ["il_unavailable_multiple_exits"] }), rewardsUsd: 0, currentPriceUsd: 1, priceReasonCodes: [] });
  assert.equal(noBasket.status, "unavailable");
  assert.deepEqual(noBasket.reasonCodes, ["il_unavailable_multiple_exits"]);
  const noPrice = computeAssetBreakEven({ inputs: inputs(), rewardsUsd: 0, currentPriceUsd: null, priceReasonCodes: ["asset_price_unavailable"] });
  // The price comes from history; only the comparison with today needs the current price.
  assert.equal(noPrice.status, "unavailable");
  assert.equal(noPrice.breakEvenPriceUsd, 1_200);
  assert.equal(noPrice.differenceAtCurrentUsd, null);
  assert.deepEqual(noPrice.reasonCodes, ["asset_price_unavailable"]);
  assert.equal(computeAssetBreakEven({ inputs: inputs(), rewardsUsd: null, currentPriceUsd: 1, priceReasonCodes: [] }).status, "unavailable");
});

test("asset break-even of the portfolio sums the closed deposits that share the volatile asset", () => {
  const a = computeAssetBreakEven({ inputs: inputs(), rewardsUsd: 500, currentPriceUsd: 1_200, priceReasonCodes: [] });
  const b = computeAssetBreakEven({
    inputs: inputs({ withdrawn: { stableUsd: 1_000, volatile: 3 }, hodl: { stableUsd: 4_000, volatile: 1 } }), rewardsUsd: 100, currentPriceUsd: 1_200, priceReasonCodes: [],
  });
  const other = computeAssetBreakEven({ inputs: inputs({ volatileAddress: "0x00000000000000000000000000000000000000cc" }), rewardsUsd: 0, currentPriceUsd: 5, priceReasonCodes: [] });
  const broken = computeAssetBreakEven({ inputs: inputs({ hodl: null, assetReasonCodes: ["il_unavailable_coverage"] }), rewardsUsd: 0, currentPriceUsd: 1_200, priceReasonCodes: [] });
  const groups = aggregateAssetBreakEven([a, b, other, broken], 8453);
  const group = groups.find((item) => item.volatileAddress === VOL)!;
  // Σ hodlStable 9000, Σ withdrawnStable 3000, Σ rewards 600, Σ withdrawn 7, Σ hodl 2.5: p* = (9000 − 3000 − 600) / 4.5 = 1200.
  assert.equal(group.breakEvenPriceUsd, 1_200);
  assert.deepEqual([group.includedCount, group.excludedCount, group.coverage], [2, 1, "partial"]);
  assert.equal(group.status, "ahead");
  assert.equal(groups.length, 2);
});

// One figure for every screen ----------------------------------------------------------

test("every screen reads a break-even price the same way: a price, or why there is none", () => {
  const view = { breakEvenPriceUsd: 1_875, status: "not_covered", reasonCodes: ["asset_price_unavailable"] };
  assert.deepEqual(breakEvenPriceFigure(view), { value: 1_875, reasonCodes: [] });
  assert.deepEqual(breakEvenPriceFigure({ breakEvenPriceUsd: null, status: "unavailable", reasonCodes: ["aero_price_unavailable"] }), { value: null, reasonCodes: ["aero_price_unavailable"] });
  assert.deepEqual(breakEvenPriceFigure({ breakEvenPriceUsd: null, status: "covered_at_any_price", reasonCodes: [] }), { value: null, reasonCodes: ["break_even_covered_at_any_price"] });
  assert.deepEqual(breakEvenPriceFigure({ breakEvenPriceUsd: null, status: "not_price_dependent", reasonCodes: [] }), { value: null, reasonCodes: ["break_even_not_price_dependent"] });
  assert.deepEqual(breakEvenPriceFigure({ breakEvenPriceUsd: null, status: "unreachable", reasonCodes: [] }), { value: null, reasonCodes: ["break_even_unreachable"] });
  assert.deepEqual(breakEvenPriceFigure({ breakEvenPriceUsd: null, status: "unavailable", reasonCodes: [] }), { value: null, reasonCodes: ["break_even_inputs_not_materialized"] });
  assert.deepEqual(breakEvenPriceFigure(undefined), { value: null, reasonCodes: ["break_even_inputs_not_materialized"] });
});

// FR-015 ------------------------------------------------------------------------------

test("capital rewards: other income, sold AERO at proceeds, held AERO at the current price", () => {
  const rewards = capitalRewardsUsd({
    otherIncomeUsd: 100, aeroClaimed: 300, pendingAero: 0, currentAeroPriceUsd: 2, reasonCodes: [],
    fate: { soldAero: 100, soldProceedsUsd: 150, heldAero: 200, lockedAero: 0, unresolvedAero: 0, reasonCodes: [] },
  });
  assert.deepEqual(rewards, { usd: 100 + 150 + 400, reasonCodes: [] });
});

test("capital rewards: pending AERO counts at the current price", () => {
  const rewards = capitalRewardsUsd({
    otherIncomeUsd: 0, aeroClaimed: 0, pendingAero: 10, currentAeroPriceUsd: 2, reasonCodes: [],
    fate: noFate,
  });
  assert.equal(rewards.usd, 20);
});

test("capital rewards: unresolved AERO leaves the rewards unknown, never a guess", () => {
  const rewards = capitalRewardsUsd({
    otherIncomeUsd: 100, aeroClaimed: 300, pendingAero: 0, currentAeroPriceUsd: 2, reasonCodes: [],
    fate: { soldAero: 0, soldProceedsUsd: 0, heldAero: 200, lockedAero: 0, unresolvedAero: 100, reasonCodes: ["earned_aero_bridged"] },
  });
  assert.equal(rewards.usd, null);
  assert.deepEqual(rewards.reasonCodes, ["earned_aero_bridged", "earned_aero_sale_unresolved"]);
});

test("capital rewards: locked AERO is still the deposit's AERO, valued at the current price", () => {
  const rewards = capitalRewardsUsd({
    otherIncomeUsd: 100, aeroClaimed: 300, pendingAero: 10, currentAeroPriceUsd: 2, reasonCodes: [],
    fate: { soldAero: 100, soldProceedsUsd: 150, heldAero: 50, lockedAero: 150, unresolvedAero: 0, reasonCodes: [] },
  });
  assert.deepEqual(rewards, { usd: 100 + 150 + (50 + 150 + 10) * 2, reasonCodes: [] });
});

test("capital rewards: held AERO needs the current AERO price", () => {
  const rewards = capitalRewardsUsd({
    otherIncomeUsd: 0, aeroClaimed: 5, pendingAero: 0, currentAeroPriceUsd: null, reasonCodes: ["aero_price_unavailable"],
    fate: { soldAero: 0, soldProceedsUsd: 0, heldAero: 5, lockedAero: 0, unresolvedAero: 0, reasonCodes: [] },
  });
  assert.equal(rewards.usd, null);
  assert.deepEqual(rewards.reasonCodes, ["aero_price_unavailable"]);
});

test("closed capital break-even: p = (entry − withdrawn stable − rewards) / withdrawn volatile", () => {
  // (10000 − 2000 − 500) / 4 = 1875.
  const view = computeClosedCapitalBreakEven({ inputs: inputs(), rewardsUsd: 500, rewardReasonCodes: [], currentPriceUsd: 1_500, priceReasonCodes: [] });
  assert.equal(view.breakEvenPriceUsd, 1_875);
  assert.equal(view.status, "not_covered");
  assert.ok(Math.abs((view.moveNeededPct ?? 0) - 0.25) < 1e-12);
  assert.equal(view.resultUsd, 2_000 + 4 * 1_500 + 500 - 10_000);
  assert.equal(computeClosedCapitalBreakEven({ inputs: inputs(), rewardsUsd: 500, rewardReasonCodes: [], currentPriceUsd: 2_000, priceReasonCodes: [] }).status, "covered");
});

test("closed capital break-even: no volatile asset withdrawn does not depend on its price", () => {
  const view = computeClosedCapitalBreakEven({
    inputs: inputs({ withdrawn: { stableUsd: 9_000, volatile: 0 } }), rewardsUsd: 500, rewardReasonCodes: [], currentPriceUsd: 1_500, priceReasonCodes: [],
  });
  assert.equal(view.status, "not_price_dependent");
  assert.equal(view.breakEvenPriceUsd, null);
  assert.equal(view.resultUsd, 9_000 + 500 - 10_000);
});

test("closed capital break-even: capital already recovered at any price", () => {
  const view = computeClosedCapitalBreakEven({
    inputs: inputs({ withdrawn: { stableUsd: 9_800, volatile: 1 } }), rewardsUsd: 500, rewardReasonCodes: [], currentPriceUsd: 1_500, priceReasonCodes: [],
  });
  assert.equal(view.status, "covered_at_any_price");
  assert.equal(view.breakEvenPriceUsd, null);
});

test("closed capital break-even: missing inputs or rewards leave it unavailable with their reasons", () => {
  const noEntry = computeClosedCapitalBreakEven({ inputs: inputs({ entryUsd: null, reasonCodes: ["il_unavailable_coverage"] }), rewardsUsd: 0, rewardReasonCodes: [], currentPriceUsd: 1, priceReasonCodes: [] });
  assert.deepEqual([noEntry.status, noEntry.reasonCodes], ["unavailable", ["il_unavailable_coverage"]]);
  const noRewards = computeClosedCapitalBreakEven({ inputs: inputs(), rewardsUsd: null, rewardReasonCodes: ["earned_aero_bridged"], currentPriceUsd: 1, priceReasonCodes: [] });
  assert.deepEqual([noRewards.status, noRewards.reasonCodes], ["unavailable", ["earned_aero_bridged"]]);
  const noPrice = computeClosedCapitalBreakEven({ inputs: inputs(), rewardsUsd: 0, rewardReasonCodes: [], currentPriceUsd: null, priceReasonCodes: ["asset_price_unavailable"] });
  assert.equal(noPrice.status, "unavailable");
  assert.equal(noPrice.breakEvenPriceUsd, 1_000 * 2);
});

// Open position curve -----------------------------------------------------------------

const DEC0 = 18;
const DEC1 = 6;
const tickOf = (usdcPerEth: number) => Math.round(Math.log(usdcPerEth * 10 ** (DEC1 - DEC0)) / Math.log(1.0001) / 10) * 10;
const LOWER = tickOf(2_000);
const UPPER = tickOf(4_000);
const LIQUIDITY = 10n ** 15n;

/** The same curve in floating point, from the Uniswap v3 formulas, to check the exact solver against. */
function floatValue(priceUsd: number, stableUsd = 1) {
  const sqrt = (p: number) => Math.sqrt(p * 10 ** (DEC1 - DEC0));
  const a = Math.sqrt(1.0001 ** LOWER);
  const b = Math.sqrt(1.0001 ** UPPER);
  const s = Math.min(Math.max(sqrt(priceUsd / stableUsd), a), b);
  const l = Number(LIQUIDITY);
  const amount0 = l * (1 / s - 1 / b) / 10 ** DEC0;
  const amount1 = l * (s - a) / 10 ** DEC1;
  return amount0 * priceUsd + amount1 * stableUsd;
}
const solve = (targetUsd: number, extra: Partial<Parameters<typeof solveOpenPositionPrice>[0]> = {}) => solveOpenPositionPrice({
  liquidity: LIQUIDITY, tickLower: LOWER, tickUpper: UPPER, decimals0: DEC0, decimals1: DEC1, volatileIsToken0: true, stablePriceUsd: 1, targetUsd, ...extra,
});

test("open position curve: the price where the position is worth the target, inside the range", () => {
  const result = solve(floatValue(3_000));
  assert.equal(result.kind, "price");
  assert.ok(Math.abs((result as { priceUsd: number }).priceUsd / 3_000 - 1) < 1e-4);
});

test("open position curve: below the range the position is all volatile and its value is linear in the price", () => {
  const target = floatValue(1_000);
  const result = solve(target);
  assert.equal(result.kind, "price");
  assert.ok(Math.abs((result as { priceUsd: number }).priceUsd / 1_000 - 1) < 1e-4);
});

test("open position curve: more than the all-stable value above the range is unreachable", () => {
  const ceiling = floatValue(100_000);
  assert.equal(solve(ceiling * 1.01).kind, "unreachable");
  assert.equal(solve(ceiling * 0.99).kind, "price");
});

test("open position curve: nothing left to recover is covered at any price", () => {
  assert.equal(solve(0).kind, "any_price");
  assert.equal(solve(-5).kind, "any_price");
});

test("open position curve: the stable token as token0 gives the mirrored curve", () => {
  // token0 = stable (6 decimals), token1 = volatile (18): the pool price is volatile per stable.
  const tickLower = -tickOf(4_000) - 0;
  const tickUpper = -tickOf(2_000);
  const result = solveOpenPositionPrice({
    liquidity: LIQUIDITY, tickLower, tickUpper, decimals0: DEC1, decimals1: DEC0, volatileIsToken0: false, stablePriceUsd: 1, targetUsd: floatValue(3_000),
  });
  assert.equal(result.kind, "price");
  assert.ok(Math.abs((result as { priceUsd: number }).priceUsd / 3_000 - 1) < 2e-3);
});

test("open capital break-even: rewards lower the value the position must reach", () => {
  const entry = floatValue(3_000) + 400;
  const view = computeOpenCapitalBreakEven({
    inputs: inputs({ entryUsd: entry, withdrawn: null, hodl: null }), rewardsUsd: 400, rewardReasonCodes: [], currentPriceUsd: 2_500, priceReasonCodes: [],
    curve: { liquidity: LIQUIDITY, tickLower: LOWER, tickUpper: UPPER, decimals0: DEC0, decimals1: DEC1, volatileIsToken0: true, stablePriceUsd: 1 },
  });
  assert.equal(view.status, "not_covered");
  assert.ok(Math.abs((view.breakEvenPriceUsd ?? 0) / 3_000 - 1) < 1e-4);
  assert.ok(Math.abs((view.moveNeededPct ?? 0) - 0.2) < 1e-3);
  assert.equal(view.basis, "current");
});

test("open capital break-even: no liquidity or ticks leaves it unavailable, never an estimate", () => {
  const view = computeOpenCapitalBreakEven({
    inputs: inputs({ withdrawn: null, hodl: null }), rewardsUsd: 0, rewardReasonCodes: [], currentPriceUsd: 2_500, priceReasonCodes: [], curve: null,
  });
  assert.equal(view.status, "unavailable");
  assert.deepEqual(view.reasonCodes, ["position_liquidity_unavailable"]);
});

test("open capital break-even: capital above what the position can ever be worth is unreachable", () => {
  const view = computeOpenCapitalBreakEven({
    inputs: inputs({ entryUsd: floatValue(100_000) * 2, withdrawn: null, hodl: null }), rewardsUsd: 0, rewardReasonCodes: [], currentPriceUsd: 2_500, priceReasonCodes: [],
    curve: { liquidity: LIQUIDITY, tickLower: LOWER, tickUpper: UPPER, decimals0: DEC0, decimals1: DEC1, volatileIsToken0: true, stablePriceUsd: 1 },
  });
  assert.equal(view.status, "unreachable");
  assert.equal(view.breakEvenPriceUsd, null);
});

// Inputs from the deposit's own history -----------------------------------------------

import { buildPositionBreakEvenInputs } from "./positionBreakEven";

const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BASE_CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const delta = (tokenAddress: string, direction: "in" | "out", amountFormatted: string, usdValue: number | null) => ({ tokenAddress, direction, amountFormatted, usdValue });
const closedLifecycle = [
  { eventType: "mint_position", signedTokenDeltas: [delta(BASE_USDC, "out", "5000", 5_000), delta(BASE_CBBTC, "out", "0.05", 5_000)] },
  { eventType: "withdraw", signedTokenDeltas: [delta(BASE_USDC, "in", "2000", 2_000), delta(BASE_CBBTC, "in", "0.1", 8_000)] },
];
const history = (overrides: Record<string, unknown> = {}) => ({
  chainId: 8453, token0Address: BASE_USDC, token1Address: BASE_CBBTC, status: "closed" as const, evidenced: true, migrated: false,
  ilReasonCodes: [], coverageReasonCodes: [], lifecycle: closedLifecycle, capitalEnteredUsd: 10_000, exitHoldAvailable: true, earnedAero: null,
  ...overrides,
});

test("inputs: a closed USDC and volatile deposit carries both baskets at the exit-implied prices", () => {
  const result = buildPositionBreakEvenInputs(history());
  assert.equal(result.stableAddress, BASE_USDC);
  assert.equal(result.volatileAddress, BASE_CBBTC);
  assert.equal(result.entryUsd, 10_000);
  assert.deepEqual(result.withdrawn, { stableUsd: 2_000, volatile: 0.1 });
  // The deposited 5000 USDC at the exit price of USDC (1), and the 0.05 volatile deposited.
  assert.deepEqual(result.hodl, { stableUsd: 5_000, volatile: 0.05 });
  assert.deepEqual([result.reasonCodes, result.assetReasonCodes], [[], []]);
});

test("inputs: a pair without exactly one USD stablecoin has no break-even", () => {
  for (const tokens of [{ token1Address: BASE_USDC }, { token0Address: BASE_CBBTC }]) {
    const result = buildPositionBreakEvenInputs(history(tokens));
    assert.deepEqual(result.reasonCodes, ["pair_not_stable_volatile"]);
    assert.equal(result.withdrawn, null);
  }
});

test("inputs: a chain with no stablecoin list is never guessed", () => {
  const result = buildPositionBreakEvenInputs(history({ chainId: 10 }));
  assert.deepEqual(result.reasonCodes, ["stablecoin_list_unconfigured"]);
  assert.deepEqual(result.assetReasonCodes, ["stablecoin_list_unconfigured"]);
});

test("inputs: a closed deposit without an exit-priced IL keeps its capital figure but not the asset one", () => {
  const result = buildPositionBreakEvenInputs(history({ exitHoldAvailable: false, ilReasonCodes: ["il_unavailable_multiple_exits"] }));
  assert.equal(result.hodl, null);
  assert.deepEqual(result.assetReasonCodes, ["il_unavailable_multiple_exits"]);
  assert.deepEqual(result.withdrawn, { stableUsd: 2_000, volatile: 0.1 });
  assert.deepEqual(result.reasonCodes, []);
});

test("inputs: partial coverage, a migration or a transferred-in position are unavailable for both", () => {
  assert.deepEqual(buildPositionBreakEvenInputs(history({ evidenced: false, coverageReasonCodes: ["missing_events"] })).reasonCodes, ["il_unavailable_coverage", "missing_events"]);
  assert.deepEqual(buildPositionBreakEvenInputs(history({ migrated: true })).reasonCodes, ["break_even_migrated_position"]);
  const transferred = buildPositionBreakEvenInputs(history({ lifecycle: [{ eventType: "transfer_in" }, ...closedLifecycle] }));
  assert.deepEqual(transferred.reasonCodes, ["il_unavailable_transfer_in"]);
});

test("inputs: a token outside the pair, or a withdrawn stable leg with no price, is unavailable", () => {
  const stranger = buildPositionBreakEvenInputs(history({
    lifecycle: [closedLifecycle[0], { eventType: "withdraw", signedTokenDeltas: [delta("0xdead", "in", "1", 1)] }],
  }));
  assert.deepEqual(stranger.reasonCodes, ["basket_tokens_unexpected"]);
  const unpriced = buildPositionBreakEvenInputs(history({
    lifecycle: [closedLifecycle[0], { eventType: "withdraw", signedTokenDeltas: [delta(BASE_USDC, "in", "2000", null), delta(BASE_CBBTC, "in", "0.1", 8_000)] }],
  }));
  assert.deepEqual(unpriced.reasonCodes, ["basket_unpriced"]);
});

test("inputs: a closed deposit that left only stable has no volatile withdrawn", () => {
  const result = buildPositionBreakEvenInputs(history({
    exitHoldAvailable: false, ilReasonCodes: ["il_unavailable_hold_unpriced"],
    lifecycle: [closedLifecycle[0], { eventType: "withdraw", signedTokenDeltas: [delta(BASE_USDC, "in", "9500", 9_500)] }],
  }));
  assert.deepEqual(result.withdrawn, { stableUsd: 9_500, volatile: 0 });
});

test("inputs: an open deposit has only its entry capital, and a partial withdrawal is unavailable", () => {
  const open = buildPositionBreakEvenInputs(history({ status: "open", lifecycle: [closedLifecycle[0]], exitHoldAvailable: false }));
  assert.equal(open.entryUsd, 10_000);
  assert.equal(open.withdrawn, null);
  assert.deepEqual(open.reasonCodes, []);
  assert.deepEqual(open.assetReasonCodes, ["asset_break_even_open_deposit"]);
  const partial = buildPositionBreakEvenInputs(history({ status: "open" }));
  assert.deepEqual(partial.reasonCodes, ["il_unavailable_partial_withdrawal"]);
});

test("inputs: the volatile asset being AERO is unavailable, since its rewards would move with it", () => {
  const aero = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
  const result = buildPositionBreakEvenInputs(history({
    token1Address: aero,
    lifecycle: [
      { eventType: "mint_position", signedTokenDeltas: [delta(BASE_USDC, "out", "5000", 5_000), delta(aero, "out", "5000", 5_000)] },
      { eventType: "withdraw", signedTokenDeltas: [delta(BASE_USDC, "in", "2000", 2_000), delta(aero, "in", "9000", 8_000)] },
    ],
  }));
  assert.deepEqual(result.reasonCodes, ["volatile_asset_is_aero"]);
  assert.equal(result.entryUsd, null);
  // The asset break-even uses no AERO valuation, so it stays.
  assert.deepEqual(result.assetReasonCodes, []);
  assert.notEqual(result.hodl, null);
});

// Request time -----------------------------------------------------------------------

import { applyPositionBreakEven, positionBreakEvenTokens } from "./positionBreakEven";
import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";

const STABLE = "0x00000000000000000000000000000000000000bb";

const row = (overrides: Record<string, unknown> = {}) => ({
  depositId: "8453:0xpm:1", status: "closed", totalRewardsUsd: 500,
  positionBreakEvenInputs: inputs({ stableAddress: STABLE }),
  aeroBreakEvenInputs: { aeroClaimed: 300, otherIncomeUsd: 100, reasonCodes: [] },
  aeroBreakEven: { aeroEarned: { pending: null }, currentAeroPriceUsd: 2, reasonCodes: [] },
  ...overrides,
});
const prices = (entries: Array<[string, number]>) => new Map(entries);
const liveResult = (positions: unknown[], tokenInfo: Record<string, unknown> = {}): LiveSnapshotResult => ({
  status: "ok", source: "live", ageSeconds: 1,
  snapshot: { chainId: 8453, walletAddress: "0x1", blockNumber: "1", blockTimestamp: null, capturedAt: "", locks: [], coverage: "full", reasonCodes: [], positions, tokenInfo } as unknown as LiveSnapshot,
});

test("request time: a closed deposit gets both blocks, the capital one with sold AERO at proceeds and held AERO at the current price", () => {
  const withFate = row({
    positionBreakEvenInputs: inputs({ stableAddress: STABLE, earnedAero: { soldAero: 100, soldProceedsUsd: 150, heldAero: 200, lockedAero: 0, unresolvedAero: 0, reasonCodes: [] } }),
  });
  const [result] = applyPositionBreakEven([withFate], { result: null, prices: prices([[VOL, 1_500]]) });
  // Rewards: 100 other + 150 sold + 200 × 2 held = 650. p = (10000 − 2000 − 650) / 4.
  assert.equal(result.capitalBreakEven.rewardsUsd, 650);
  assert.equal(result.capitalBreakEven.breakEvenPriceUsd, 1_837.5);
  assert.equal(result.capitalBreakEven.status, "not_covered");
  // The asset figure uses the rewards the deposit shows: (5000 − 2000 − 500) / 2.5.
  assert.equal(result.assetBreakEven.breakEvenPriceUsd, 1_000);
  assert.equal(result.assetBreakEven.status, "ahead");
});

test("request time: no current price for the volatile asset leaves the comparison unavailable", () => {
  const [result] = applyPositionBreakEven([row()], { result: null, prices: prices([]) });
  assert.equal(result.assetBreakEven.status, "unavailable");
  assert.deepEqual(result.assetBreakEven.reasonCodes, ["asset_price_unavailable"]);
  assert.equal(result.capitalBreakEven.status, "unavailable");
});

test("request time: AERO that cannot be attributed leaves the capital break-even unavailable but not the asset one", () => {
  const unresolved = row({
    positionBreakEvenInputs: inputs({ stableAddress: STABLE, earnedAero: { soldAero: 0, soldProceedsUsd: 0, heldAero: 0, lockedAero: 0, unresolvedAero: 300, reasonCodes: ["earned_aero_bridged"] } }),
  });
  const [result] = applyPositionBreakEven([unresolved], { result: null, prices: prices([[VOL, 1_500]]) });
  assert.equal(result.capitalBreakEven.status, "unavailable");
  assert.deepEqual(result.capitalBreakEven.reasonCodes, ["earned_aero_bridged", "earned_aero_sale_unresolved"]);
  assert.equal(result.assetBreakEven.status, "ahead");
});

const openPosition = (overrides: Record<string, unknown> = {}) => ({
  chainId: 8453, positionManager: "0xPM", tokenId: "1", closed: false, token0: VOL, token1: STABLE,
  tickLower: LOWER, tickUpper: UPPER, liquidity: LIQUIDITY.toString(), ...overrides,
});
const openRow = (overrides: Record<string, unknown> = {}) => row({
  status: "open_active", totalRewardsUsd: 0,
  positionBreakEvenInputs: inputs({ stableAddress: STABLE, entryUsd: floatValue(3_000) + 400, withdrawn: null, hodl: null, earnedAero: noFate }),
  aeroBreakEvenInputs: { aeroClaimed: 0, otherIncomeUsd: 400, reasonCodes: [] },
  aeroBreakEven: { aeroEarned: { pending: 0 }, currentAeroPriceUsd: 2, reasonCodes: [] },
  ...overrides,
});
const tokenInfo = { [VOL]: { decimals: DEC0, price: { usd: 2_500 } }, [STABLE]: { decimals: DEC1, price: { usd: 1 } } };

test("request time: an open deposit solves its price on the live position's own curve", () => {
  const [result] = applyPositionBreakEven([openRow()], { result: liveResult([openPosition()], tokenInfo), prices: prices([[VOL, 2_500], [STABLE, 1]]) });
  assert.equal(result.capitalBreakEven.basis, "current");
  assert.ok(Math.abs((result.capitalBreakEven.breakEvenPriceUsd ?? 0) / 3_000 - 1) < 1e-4);
  assert.equal(result.capitalBreakEven.status, "not_covered");
  // An open deposit has no asset break-even: it is closed deposits only.
  assert.equal(result.assetBreakEven.status, "unavailable");
  assert.deepEqual(result.assetBreakEven.reasonCodes, ["asset_break_even_open_deposit"]);
});

test("request time: an open deposit with no live liquidity is unavailable, never estimated", () => {
  const [none] = applyPositionBreakEven([openRow()], { result: liveResult([]), prices: prices([[VOL, 2_500], [STABLE, 1]]) });
  assert.deepEqual([none.capitalBreakEven.status, none.capitalBreakEven.reasonCodes], ["unavailable", ["position_liquidity_unavailable"]]);
  const [staleOnly] = applyPositionBreakEven([openRow()], { result: { ...liveResult([openPosition()], tokenInfo), status: "stale", source: "last_good", error: "x" } as LiveSnapshotResult, prices: prices([[VOL, 2_500], [STABLE, 1]]) });
  // A stale copy still has the position, so the curve exists; its value comes from the same stored liquidity.
  assert.equal(staleOnly.capitalBreakEven.status, "not_covered");
  const [wrongPair] = applyPositionBreakEven([openRow()], { result: liveResult([openPosition({ token1: "0xother" })], tokenInfo), prices: prices([[VOL, 2_500], [STABLE, 1]]) });
  assert.equal(wrongPair.capitalBreakEven.status, "unavailable");
});

test("request time: pending AERO that cannot be read leaves an open deposit unavailable", () => {
  const unknown = openRow({ aeroBreakEven: { aeroEarned: { pending: null }, currentAeroPriceUsd: 2, reasonCodes: ["pending_aero_unavailable", "il_unavailable_coverage"] } });
  const [result] = applyPositionBreakEven([unknown], { result: liveResult([openPosition()], tokenInfo), prices: prices([[VOL, 2_500], [STABLE, 1]]) });
  assert.equal(result.capitalBreakEven.status, "unavailable");
  assert.deepEqual(result.capitalBreakEven.reasonCodes, ["pending_aero_unavailable"]);
});

test("the tokens a deposit's break-even needs are its volatile and stable legs", () => {
  assert.deepEqual(positionBreakEvenTokens([row(), row({ positionBreakEvenInputs: null })]), [VOL, STABLE, null, null]);
});

test("request time: the volatile asset's symbol travels with both blocks and the portfolio group", () => {
  const named = row({ token0Address: STABLE, token1Address: VOL, token0Symbol: "USDC", token1Symbol: "VOL" });
  const [result] = applyPositionBreakEven([named], { result: null, prices: prices([[VOL, 1_500]]) });
  assert.equal(result.assetBreakEven.volatileSymbol, "VOL");
  assert.equal(result.capitalBreakEven.volatileSymbol, "VOL");
  assert.equal(aggregateAssetBreakEven([result.assetBreakEven], 8453)[0]?.volatileSymbol, "VOL");
});

test("portfolio asset break-even keeps a group whose every closed deposit is excluded", () => {
  const broken = (reason: string) => computeAssetBreakEven({ inputs: inputs({ hodl: null, assetReasonCodes: [reason] }), rewardsUsd: 0, currentPriceUsd: 1_200, priceReasonCodes: [] });
  const groups = aggregateAssetBreakEven([broken("il_unavailable_coverage"), broken("il_unavailable_multiple_exits")], 8453);
  assert.equal(groups.length, 1);
  assert.deepEqual([groups[0]!.status, groups[0]!.includedCount, groups[0]!.excludedCount, groups[0]!.coverage], ["unavailable", 0, 2, "partial"]);
  assert.deepEqual(groups[0]!.reasonCodes, ["il_unavailable_coverage", "il_unavailable_multiple_exits"]);
  assert.equal(groups[0]!.breakEvenPriceUsd, null);
});

test("asset break-even is unavailable when a claim-time reward value is missing", () => {
  const view = computeAssetBreakEven({ inputs: inputs({ rewardsPriced: false }), rewardsUsd: 500, currentPriceUsd: 1_200, priceReasonCodes: [] });
  assert.equal(view.status, "unavailable");
  assert.equal(view.breakEvenPriceUsd, null);
  assert.deepEqual(view.reasonCodes, ["rewards_unpriced"]);
});

test("inputs: the completeness of the reward prices is stored", () => {
  assert.equal(buildPositionBreakEvenInputs(history({ rewardsPriced: false })).rewardsPriced, false);
  assert.equal(buildPositionBreakEvenInputs(history({ rewardsPriced: true })).rewardsPriced, true);
});

// Capital break-even of a new range (spec 020 FR-006) ---------------------------------

import { computeNewRangeCapitalBreakEven, type CapitalBreakEvenView } from "./positionBreakEven";

const newRangeCurve = { liquidity: LIQUIDITY, tickLower: LOWER, tickUpper: UPPER, decimals0: DEC0, decimals1: DEC1, volatileIsToken0: true, stablePriceUsd: 1 };
const capitalOf = (overrides: Partial<CapitalBreakEvenView> = {}): CapitalBreakEvenView => ({
  basis: "current", volatileAddress: VOL, entryUsd: floatValue(3_000) + 400, rewardsUsd: 400, breakEvenPriceUsd: 2_900, currentPriceUsd: 2_500,
  moveNeededPct: 0.16, resultUsd: null, status: "not_covered", reasonCodes: [], ...overrides,
});

test("new range capital break-even: the price where the new range's position plus the same rewards equals the capital put in", () => {
  const view = computeNewRangeCapitalBreakEven({ current: capitalOf(), curve: newRangeCurve, currentPriceUsd: 2_500 });
  assert.equal(view.status, "not_covered");
  assert.ok(Math.abs((view.breakEvenPriceUsd ?? 0) / 3_000 - 1) < 1e-4);
  assert.ok(Math.abs((view.moveNeededPct ?? 0) - 0.2) < 1e-3);
});

test("new range capital break-even: keeps the deposit's reason codes when its capital or rewards are unknown", () => {
  assert.deepEqual(computeNewRangeCapitalBreakEven({ current: undefined, curve: newRangeCurve, currentPriceUsd: 1 }).reasonCodes, ["break_even_inputs_not_materialized"]);
  const aero = computeNewRangeCapitalBreakEven({ current: capitalOf({ entryUsd: null, rewardsUsd: null, reasonCodes: ["volatile_asset_is_aero"], status: "unavailable", breakEvenPriceUsd: null }), curve: newRangeCurve, currentPriceUsd: 1 });
  assert.equal(aero.status, "unavailable");
  assert.deepEqual(aero.reasonCodes, ["volatile_asset_is_aero"]);
  const unpriced = computeNewRangeCapitalBreakEven({ current: capitalOf({ rewardsUsd: null, reasonCodes: ["earned_aero_sale_unresolved"], status: "unavailable" }), curve: newRangeCurve, currentPriceUsd: 1 });
  assert.deepEqual(unpriced.reasonCodes, ["earned_aero_sale_unresolved"]);
  assert.deepEqual(computeNewRangeCapitalBreakEven({ current: capitalOf(), curve: null, currentPriceUsd: 1 }).reasonCodes, ["position_liquidity_unavailable"]);
});

test("new range capital break-even: capital the new range can never reach is unreachable, and covered at any price when rewards exceed it", () => {
  assert.equal(computeNewRangeCapitalBreakEven({ current: capitalOf({ entryUsd: floatValue(100_000) * 2 }), curve: newRangeCurve, currentPriceUsd: 2_500 }).status, "unreachable");
  assert.equal(computeNewRangeCapitalBreakEven({ current: capitalOf({ entryUsd: 300, rewardsUsd: 400 }), curve: newRangeCurve, currentPriceUsd: 2_500 }).status, "covered_at_any_price");
});
