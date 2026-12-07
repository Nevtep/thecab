import assert from "node:assert/strict";
import test from "node:test";

import { applyLivePoolValues, applyLiveStrategyValues } from "./overlay";

const POOL = "0x00000000000000000000000000000000000000b1";
const NPM = "0x00000000000000000000000000000000000000a1";
const WRAPPER = "0x00000000000000000000000000000000000000f1";
const CAPTURED = "2026-12-07T00:00:00.000Z";

const position = (tokenId: string, principalUsd: number | null, extra: object = {}) => ({
  chainId: 8453, positionManager: NPM, tokenId, pool: POOL, closed: false, inRange: true, valuation: { principalUsd }, ...extra,
});
const strategy = (valueUsd: number | null) => ({ wrapperAddress: WRAPPER, poolAddress: POOL, valueUsd, isInRange: true });
const result = (snapshot: object, status = "ok") =>
  ({ status, ageSeconds: 0, snapshot: { capturedAt: CAPTURED, positions: [], strategies: [], reasonCodes: [], ...snapshot } }) as never;

const pool = () => ({
  poolAddress: POOL, status: "active" as const, isInRange: true as boolean | null,
  currentManualValueUsd: 100, currentStrategyValueUsd: 40, currentResidualValueUsd: 5, currentAttributedValueUsd: 145,
  totalRewardsUsd: 9, coverageStatus: "full" as const, coverageReasonCodes: [] as string[],
  positions: {
    manualDeposits: [{ depositId: `8453:${NPM}:1`, status: "open_active", valueUsd: 100, isInRange: true }],
    automatedStrategies: [{ exposureId: "s1", valueUsd: 40 }],
  },
});
const exposures = [{ strategyExposureId: "s1", wrapperAddress: WRAPPER, status: "active" }];

test("a pool header sums live deposits and strategies, keeping residuals and accounting", () => {
  const [row] = applyLivePoolValues([pool()], result({ positions: [position("1", 150, { inRange: false }), position("2", 20)], strategies: [strategy(60)] }), exposures);
  assert.deepEqual([row.currentManualValueUsd, row.currentStrategyValueUsd, row.currentResidualValueUsd, row.currentAttributedValueUsd], [170, 60, 5, 235]);
  assert.equal(row.totalRewardsUsd, 9);
  assert.equal(row.isInRange, false);
  assert.equal(row.status, "inactive");
  assert.equal(row.positions.manualDeposits[0].valueUsd, 150);
  assert.equal(row.positions.automatedStrategies[0].valueUsd, 60);
  assert.deepEqual(row.coverageReasonCodes, ["live_current_value"]);
});

test("a segment that cannot be read live keeps its persisted value and is flagged, never zero", () => {
  for (const live of [
    result({ positions: [], strategies: [strategy(60)] }), // persisted deposit not found
    result({ positions: [position("1", null)], strategies: [strategy(60)] }),
    result({ positions: [position("1", 150)], strategies: [strategy(60)], reasonCodes: ["staked_enumeration_incomplete:aero"] }),
  ]) {
    const [row] = applyLivePoolValues([pool()], live, exposures);
    assert.equal(row.currentManualValueUsd, 100);
    assert.equal(row.currentStrategyValueUsd, 60);
    assert.equal(row.coverageStatus, "partial");
    assert.ok(row.coverageReasonCodes.includes("live_value_unavailable"));
  }
  const [noStrategy] = applyLivePoolValues([pool()], result({ positions: [position("1", 150)] }), exposures);
  assert.deepEqual([noStrategy.currentManualValueUsd, noStrategy.currentStrategyValueUsd], [150, 40]);

  const [down] = applyLivePoolValues([pool()], null, exposures);
  assert.equal(down.currentAttributedValueUsd, 145);
  assert.ok(down.coverageReasonCodes.includes("live_value_unavailable"));
});

const exposure = (id: string, extra: object = {}) => ({
  strategyExposureId: id, wrapperAddress: WRAPPER, status: "active", currentEstimatedValueUsd: 40, displayValueUsd: 40,
  coverageStatus: "share_level", coverageReasonCodes: [] as string[], ...extra,
});

test("an active strategy takes its live value by wrapper; ambiguous or closed ones do not", () => {
  const live = result({ strategies: [strategy(60)] });
  const [active, closed] = applyLiveStrategyValues([exposure("s1"), exposure("s0", { status: "closed" })] as never[], live) as ReturnType<typeof exposure>[];
  assert.deepEqual([active.currentEstimatedValueUsd, active.displayValueUsd, active.coverageStatus], [60, 60, "share_level"]);
  assert.equal(closed.currentEstimatedValueUsd, 40);
  assert.deepEqual(closed.coverageReasonCodes, []);

  // Two active exposures on one wrapper cannot split the wallet balance without inventing a rule.
  const both = applyLiveStrategyValues([exposure("s1"), exposure("s2")] as never[], live) as ReturnType<typeof exposure>[];
  assert.deepEqual(both.map((r) => [r.currentEstimatedValueUsd, r.coverageStatus]), [[40, "partial"], [40, "partial"]]);

  const [stale] = applyLiveStrategyValues([exposure("s1")] as never[], result({ strategies: [strategy(60)] }, "stale")) as ReturnType<typeof exposure>[];
  assert.deepEqual([stale.currentEstimatedValueUsd, stale.coverageStatus], [60, "partial"]);
});
