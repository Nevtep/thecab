import assert from "node:assert/strict";
import test from "node:test";

import {
  breakEvenVolatility,
  coverageRatio,
  edgeImpermanentLoss,
  expectedDaysInRange,
  exitProbabilities,
  rangeComposition,
  realizedVolatility,
  touchProbability,
  volatilityState,
} from "./model";

const near = (actual: number | null, expected: number, tolerance: number) => {
  assert.ok(actual !== null, "value is unavailable");
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
};

// Reference case of spec 020 (position 7203233, WETH/USDC on Base).
const ENTRY = { price: 1520.09, lower: 1469.4, upper: 1631.3 };
const NOW = 1462.2;

test("expected days in range at entry reproduce the reference case (1.33 days at 81%)", () => {
  near(expectedDaysInRange({ ...ENTRY, sigmaAnnual: 0.81 }), 1.33, 0.005);
});

test("expected days in range are unavailable outside the range or without volatility", () => {
  assert.equal(expectedDaysInRange({ price: NOW, lower: ENTRY.lower, upper: ENTRY.upper, sigmaAnnual: 0.81 }), null);
  assert.equal(expectedDaysInRange({ ...ENTRY, sigmaAnnual: 0 }), null);
});

test("exit probabilities are d2/(d1+d2) below and d1/(d1+d2) above", () => {
  const result = exitProbabilities(ENTRY);
  assert.ok(result);
  const d1 = Math.log(ENTRY.price / ENTRY.lower);
  const d2 = Math.log(ENTRY.upper / ENTRY.price);
  near(result.below, d2 / (d1 + d2), 1e-12);
  near(result.above, d1 / (d1 + d2), 1e-12);
});

test("the chance to touch the range again within 24 h reproduces the reference wording (91%)", () => {
  near(touchProbability({ price: NOW, edge: ENTRY.lower, sigmaAnnual: 0.81, hours: 24 }), 0.908, 0.001);
  // Longer horizons can only raise it; zero distance is a certain touch.
  const six = touchProbability({ price: NOW, edge: ENTRY.lower, sigmaAnnual: 0.81, hours: 6 })!;
  const seventyTwo = touchProbability({ price: NOW, edge: ENTRY.lower, sigmaAnnual: 0.81, hours: 72 })!;
  assert.ok(six < 0.908 && seventyTwo > 0.908);
  assert.equal(touchProbability({ price: 100, edge: 100, sigmaAnnual: 0.5, hours: 1 }), 1);
  assert.equal(touchProbability({ price: 100, edge: 90, sigmaAnnual: null, hours: 1 }), null);
});

test("edge impermanent loss uses the stable leg below and the volatile leg above", () => {
  const composition = rangeComposition({ price: 100, lower: 90, upper: 110, valueQuote: 1000 });
  assert.ok(composition);
  near(composition.amount0 * 100 + composition.amount1, 1000, 1e-9);
  const il = edgeImpermanentLoss({ price: 100, lower: 90, upper: 110, amount0: composition.amount0, amount1: composition.amount1 });
  near(il.below, composition.amount1 * (1 - Math.sqrt(90 / 100)), 1e-9);
  near(il.above, composition.amount0 * 110 * (1 - Math.sqrt(100 / 110)), 1e-9);
});

test("a centered re-range reproduces the reference coverage (0.96 at 81%, 0.40 at 125%) and σ* of 79%", () => {
  const halfWidth = Math.log(ENTRY.upper / ENTRY.lower) / 2;
  const lower = NOW * Math.exp(-halfWidth);
  const upper = NOW * Math.exp(halfWidth);
  const composition = rangeComposition({ price: NOW, lower, upper, valueQuote: 34_849 })!;
  // Measured rate: $383 of AERO over 1.3 days, scaled by liquidity at the same capital.
  const current = 23.833 / (1 / Math.sqrt(ENTRY.lower) - 1 / Math.sqrt(ENTRY.upper));
  const rate = (383 / 1.3) * (composition.liquidity / current);
  const il = edgeImpermanentLoss({ price: NOW, lower, upper, amount0: composition.amount0, amount1: composition.amount1 });
  const exits = exitProbabilities({ price: NOW, lower, upper })!;
  const at = (sigmaAnnual: number) => coverageRatio({
    rewardRatePerDay: rate,
    expectedDays: expectedDaysInRange({ price: NOW, lower, upper, sigmaAnnual }),
    il,
    exits,
  });
  near(at(0.81), 0.96, 0.01);
  near(at(1.25), 0.40, 0.01);
  near(breakEvenVolatility({ sigmaAnnual: 0.81, coverage: at(0.81) }), 0.79, 0.01);
  near(breakEvenVolatility({ sigmaAnnual: 1.25, coverage: at(1.25) }), 0.79, 0.01);
});

test("coverage is unavailable when an input is missing or the expected loss is zero", () => {
  const exits = { below: 0.5, above: 0.5 };
  assert.equal(coverageRatio({ rewardRatePerDay: null, expectedDays: 1, il: { below: 1, above: 1 }, exits }), null);
  assert.equal(coverageRatio({ rewardRatePerDay: 1, expectedDays: null, il: { below: 1, above: 1 }, exits }), null);
  assert.equal(coverageRatio({ rewardRatePerDay: 1, expectedDays: 1, il: { below: 0, above: 0 }, exits }), null);
  assert.equal(breakEvenVolatility({ sigmaAnnual: 0.8, coverage: null }), null);
});

test("volatility state is near within ±10% of σ*, below and above outside it", () => {
  assert.equal(volatilityState({ sigmaAnnual: 0.81, sigmaStar: 0.79 }), "near");
  assert.equal(volatilityState({ sigmaAnnual: 1.25, sigmaStar: 0.79 }), "above");
  assert.equal(volatilityState({ sigmaAnnual: 0.5, sigmaStar: 0.79 }), "below");
  assert.equal(volatilityState({ sigmaAnnual: 0.869, sigmaStar: 0.79 }), "near");
  assert.equal(volatilityState({ sigmaAnnual: null, sigmaStar: 0.79 }), null);
});

test("realized volatility annualizes the zero-mean log returns of a complete window", () => {
  const hour = 3_600_000;
  const start = Date.UTC(2026, 11, 10);
  // Alternating ±1% moves every hour for 24 hours.
  const points = Array.from({ length: 25 }, (_, index) => ({ time: start + index * hour, price: index % 2 ? 101 : 100 }));
  const result = realizedVolatility({ points, sampleHours: 1, windowHours: 24, endTime: start + 24 * hour });
  assert.equal(result.status, "ok");
  const r = Math.log(101 / 100);
  near(result.status === "ok" ? result.sigmaAnnual : null, Math.abs(r) * Math.sqrt(24 * 365), 1e-9);
});

test("realized volatility is unavailable when a sample of the window is missing", () => {
  const hour = 3_600_000;
  const start = Date.UTC(2026, 11, 10);
  const points = Array.from({ length: 25 }, (_, index) => ({ time: start + index * hour, price: 100 + index }))
    .filter((_, index) => index !== 7);
  const result = realizedVolatility({ points, sampleHours: 1, windowHours: 24, endTime: start + 24 * hour });
  assert.deepEqual(result, { status: "unavailable", reasonCode: "price_history_incomplete" });
});
