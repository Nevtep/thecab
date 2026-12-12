import assert from "node:assert/strict";
import test from "node:test";

import { buildDecisionOptions, decisionSummary, statusBadge, type DecisionInputs } from "./options";

const near = (actual: number | null | undefined, expected: number, tolerance: number) => {
  assert.ok(typeof actual === "number", `value is unavailable (${actual})`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
};

// Reference case of spec 020: WETH (18) / USDC (6), tick spacing 1 so snapping stays within rounding.
const REFERENCE: DecisionInputs = {
  price: 1462.2,
  range: { lower: 1469.4, upper: 1631.3 },
  amounts: { amount0: 23.833, amount1: 0 },
  decimals: { token0: 18, token1: 6 },
  tickSpacing: 1,
  feePips: 343,
  quoteUsd: 1,
  rewardRatePerDayUsd: 383 / 1.3,
  sigma: { day: 0.81, week: 1.25 },
  bands: { h1: { lower: 1452, middle: 1469, upper: 1486 }, h4: { lower: 1400, middle: 1458, upper: 1516 } },
  widenDistancePct: 0.02,
};

test("the reference case's centered re-range covers 0.96 at 81% and 0.40 at 125%, σ* 79%", () => {
  const result = buildDecisionOptions(REFERENCE);
  const centered = result.options.find((option) => option.kind === "centered");
  assert.ok(centered && centered.kind !== "wait" && centered.kind !== "exit");
  near(centered.coverage.day, 0.96, 0.01);
  near(centered.coverage.week, 0.40, 0.01);
  near(result.sigmaStar, 0.79, 0.01);
  assert.deepEqual(result.sigmaStates, { day: "near", week: "above" });
});

test("waiting shows the rate lost per hour, the touch chance at 6, 24 and 72 h for both windows, and the kept tokens", () => {
  const wait = buildDecisionOptions(REFERENCE).options.find((option) => option.kind === "wait");
  assert.ok(wait && wait.kind === "wait");
  near(wait.rateLostPerHourUsd, 383 / 1.3 / 24, 1e-9);
  near(wait.touch.day[24], 0.908, 0.001);
  assert.ok(wait.touch.week[24]! > wait.touch.day[24]!);
  assert.deepEqual(Object.keys(wait.touch.day), ["6", "24", "72"]);
  assert.deepEqual(wait.exposure, { amount0: 23.833, amount1: 0 });
  assert.equal(wait.exitSide, "below");
  near(wait.distancePct, 1469.4 / 1462.2 - 1, 1e-9);
});

test("every re-range sells the surplus token, charges the pool fee and scales the rate by liquidity", () => {
  const result = buildDecisionOptions(REFERENCE);
  for (const option of result.options) {
    if (option.kind === "wait" || option.kind === "exit") continue;
    assert.ok(option.swap, option.kind);
    assert.equal(option.swap.sellToken, 0);
    near(option.swap.feeCostUsd, option.swap.amountIn * 1462.2 * 343 / 1_000_000, 1e-6);
    near(option.exposure.amount0 * 1462.2 + option.exposure.amount1, 23.833 * 1462.2 - option.swap.feeCostUsd!, 1e-6);
    assert.ok(option.rewardRatePerDayUsd! > 0);
    near(option.daysToCover.below, option.ilUsd.below! / option.rewardRatePerDayUsd!, 1e-9);
    near(option.daysToCover.above, option.ilUsd.above! / option.rewardRatePerDayUsd!, 1e-9);
    assert.ok(option.range.lower < 1462.2 && option.range.upper > 1462.2, option.kind);
  }
});

test("the widened range keeps the far edge and moves the near edge past the price by the chosen distance", () => {
  const widened = buildDecisionOptions(REFERENCE).options.find((option) => option.kind === "widened");
  assert.ok(widened && widened.kind === "widened");
  near(widened.range.upper, 1631.3, 0.2);
  near(widened.range.lower, 1462.2 * 0.98, 0.2);
});

test("band options take the edges of the chosen Bollinger band", () => {
  const options = buildDecisionOptions(REFERENCE).options;
  const h4 = options.find((option) => option.kind === "band_4h");
  assert.ok(h4 && h4.kind === "band_4h");
  near(h4.range.lower, 1400, 0.2);
  near(h4.range.upper, 1516, 0.2);
});

test("options are ranked by coverage, re-ranges first, with wait and exit after them", () => {
  const result = buildDecisionOptions(REFERENCE);
  const coverages = result.options.flatMap((option) => (option.kind === "wait" || option.kind === "exit" ? [] : [option.coverage.day ?? -1]));
  assert.deepEqual(coverages, [...coverages].sort((a, b) => b - a));
  assert.deepEqual(result.options.slice(-2).map((option) => option.kind), ["wait", "exit"]);
});

test("without a reward rate every coverage and σ* are unavailable with the reason code", () => {
  const result = buildDecisionOptions({ ...REFERENCE, rewardRatePerDayUsd: null });
  assert.equal(result.sigmaStar, null);
  for (const option of result.options) {
    if (option.kind === "wait" || option.kind === "exit") continue;
    assert.equal(option.coverage.day, null);
    assert.ok(option.reasonCodes.includes("reward_rate_unavailable"));
  }
});

test("without volatility the model numbers are unavailable but swap and exposure remain", () => {
  const result = buildDecisionOptions({ ...REFERENCE, sigma: { day: null, week: null } });
  const centered = result.options.find((option) => option.kind === "centered");
  assert.ok(centered && centered.kind === "centered");
  assert.equal(centered.expectedDays.day, null);
  assert.ok(centered.swap);
  assert.ok(centered.reasonCodes.includes("volatility_unavailable"));
});

test("the summary states both windows, the wait cost and the distance", () => {
  const result = buildDecisionOptions(REFERENCE);
  const summary = decisionSummary(result);
  assert.ok(summary);
  near(summary.sigmaDay, 0.81, 1e-12);
  near(summary.sigmaWeek, 1.25, 1e-12);
  const leader = result.options[0];
  assert.ok(leader.kind !== "wait" && leader.kind !== "exit");
  assert.equal(summary.leader, leader.kind);
  near(summary.bestCoverageDay, leader.coverage.day!, 1e-12);
  near(summary.bestCoverageWeek, leader.coverage.week!, 1e-12);
  near(summary.waitCostPerHourUsd, 383 / 1.3 / 24, 1e-9);
  near(summary.distancePct, 1469.4 / 1462.2 - 1, 1e-9);
});

test("badge: in range when the live price is inside the range", () => {
  const badge = statusBadge({ ...buildDecisionOptions({ ...REFERENCE, price: 1500 }), inRange: true });
  assert.equal(badge.kind, "in_range");
});

test("badge: near the range when the 24 h touch chance is at least 70%", () => {
  const badge = statusBadge({ ...buildDecisionOptions(REFERENCE), inRange: false });
  assert.equal(badge.kind, "near_range");
  near(badge.kind === "near_range" ? badge.touch24h : null, 0.908, 0.001);
});

test("badge: re-range covers when not near and the 24 h volatility is below σ*", () => {
  const far = buildDecisionOptions({ ...REFERENCE, price: 1300, sigma: { day: 0.3, week: 1.25 } });
  const badge = statusBadge({ ...far, inRange: false });
  assert.equal(badge.kind, "rerange_covers");
});

test("badge: volatility above break-even when both windows exceed σ*", () => {
  const far = buildDecisionOptions({ ...REFERENCE, price: 1300, sigma: { day: 0.3, week: 1.25 }, rewardRatePerDayUsd: 2 });
  const badge = statusBadge({ ...far, inRange: false });
  assert.equal(badge.kind, "volatility_above_break_even");
});

test("badge: unavailable with the reason code when an input is missing or no rule matches", () => {
  const missing = statusBadge({ ...buildDecisionOptions({ ...REFERENCE, sigma: { day: null, week: 1.25 } }), inRange: false });
  assert.deepEqual(missing, { kind: "unavailable", reasonCodes: ["volatility_unavailable"] });
});

test("badge: 24 h volatility at or above σ* is above break-even even when the 7-day window disagrees (spec amendment, Q3)", () => {
  // Out of range, far, 24 h above σ* and 7 d below it: the short window decides, as in the near test and the touch chance.
  const gap = buildDecisionOptions({ ...REFERENCE, price: 1300, sigma: { day: 1.25, week: 0.1 }, rewardRatePerDayUsd: 30 });
  const badge = statusBadge({ ...gap, inRange: false });
  assert.equal(badge.kind, "volatility_above_break_even");
  assert.ok(badge.kind === "volatility_above_break_even" && badge.weekDisagrees === true);
  // Both windows above σ*: the windows agree.
  const both = buildDecisionOptions({ ...REFERENCE, price: 1300, sigma: { day: 0.3, week: 1.25 }, rewardRatePerDayUsd: 2 });
  const agree = statusBadge({ ...both, inRange: false });
  assert.ok(agree.kind === "volatility_above_break_even" && agree.weekDisagrees === false);
  // 24 h exactly at σ* also belongs to the row ("at or above").
  const atEdge = { ...gap, sigma: { day: gap.sigmaStar!, week: 1.25 } };
  assert.equal(statusBadge({ ...atEdge, inRange: false }).kind, "volatility_above_break_even");
});

test("every re-range option carries the liquidity of its new position, for its capital break-even", () => {
  const centered = buildDecisionOptions(REFERENCE).options.find((option) => option.kind === "centered");
  assert.ok(centered && centered.kind === "centered");
  assert.ok(centered.liquidity !== null && centered.liquidity > 0);
});

test("either missing volatility window marks the model unavailable", () => {
  for (const sigma of [{ day: 0.81, week: null }, { day: null, week: 1.25 }]) {
    const result = buildDecisionOptions({ ...REFERENCE, sigma });
    assert.ok(result.reasonCodes.includes("volatility_unavailable"), JSON.stringify(sigma));
    const centered = result.options.find((option) => option.kind === "centered");
    assert.ok(centered && centered.reasonCodes.includes("volatility_unavailable"));
  }
});

test("an invalid Bollinger band leaves only that option unavailable", () => {
  const result = buildDecisionOptions({ ...REFERENCE, bands: { h1: { lower: -5, middle: 1460, upper: 1500 }, h4: REFERENCE.bands.h4 } });
  assert.deepEqual(result.unavailableOptions.find((option) => option.kind === "band_1h")?.reasonCodes, ["band_unavailable"]);
  assert.ok(result.options.some((option) => option.kind === "band_4h"));
});

test("badge: a missing input is reported before the out-of-range badge is chosen", () => {
  const noRate = statusBadge({ ...buildDecisionOptions({ ...REFERENCE, rewardRatePerDayUsd: null }), inRange: false });
  assert.deepEqual(noRate, { kind: "unavailable", reasonCodes: ["reward_rate_unavailable"] });
  const noQuote = statusBadge({ ...buildDecisionOptions({ ...REFERENCE, quoteUsd: null }), inRange: false });
  assert.deepEqual(noQuote, { kind: "unavailable", reasonCodes: ["quote_price_unavailable"] });
  const noWeek = statusBadge({ ...buildDecisionOptions({ ...REFERENCE, sigma: { day: 0.81, week: null } }), inRange: false });
  assert.deepEqual(noWeek, { kind: "unavailable", reasonCodes: ["volatility_unavailable"] });
});

test("a nonpositive volatility window blocks the model like a missing one", () => {
  for (const sigma of [{ day: 0, week: 1.25 }, { day: 0.81, week: 0 }]) {
    const result = buildDecisionOptions({ ...REFERENCE, sigma });
    assert.ok(result.reasonCodes.includes("volatility_not_positive"), JSON.stringify(sigma));
    const centered = result.options.find((option) => option.kind === "centered");
    assert.ok(centered && centered.reasonCodes.includes("volatility_not_positive"));
  }
});

test("the swap is solved against the fee-adjusted composition: exposure is exactly what the swap leaves", () => {
  const fee = 343 / 1_000_000;
  for (const option of buildDecisionOptions(REFERENCE).options) {
    if (option.kind === "wait" || option.kind === "exit") continue;
    assert.ok(option.swap && option.swap.sellToken === 0, option.kind);
    near(option.exposure.amount0, 23.833 - option.swap.amountIn, 1e-9);
    near(option.exposure.amount1, option.swap.amountIn * 1462.2 * (1 - fee), 1e-6);
    // The kept amounts are in the target range's own ratio, so none is left over.
    const ratio = option.exposure.amount0 / option.exposure.amount1;
    const unit = buildDecisionOptions({ ...REFERENCE, feePips: 0 }).options.find((other) => other.kind === option.kind);
    assert.ok(unit && unit.kind !== "wait" && unit.kind !== "exit");
    near(ratio, unit.exposure.amount0 / unit.exposure.amount1, 1e-9 * ratio);
  }
});
