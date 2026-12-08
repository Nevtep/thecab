import assert from "node:assert/strict";
import test from "node:test";

import { applyLivePoolValues, applyLiveStrategyValues, compareLivePositions } from "./overlay";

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
  currentManualValueUsd: 100, currentStrategyValueUsd: 40, currentResidualValueUsd: 0, currentAttributedValueUsd: 140, coveredEndDayUtc: "2026-12-01", currentValueAsOf: null as string | null,
  totalRewardsUsd: 9, coverageStatus: "full" as const, coverageReasonCodes: [] as string[],
  positions: {
    manualDeposits: [{ depositId: `8453:${NPM}:1`, status: "open_active", valueUsd: 100, isInRange: true }],
    automatedStrategies: [{ exposureId: "s1", valueUsd: 40 }],
  },
});
const exposures = [{ strategyExposureId: "s1", wrapperAddress: WRAPPER, status: "active" }];

test("a pool header sums live deposits and strategies, keeping accounting", () => {
  const [row] = applyLivePoolValues([pool()], result({ positions: [position("1", 150, { inRange: false }), position("2", 20)], strategies: [strategy(60)] }), exposures);
  assert.deepEqual([row.currentManualValueUsd, row.currentStrategyValueUsd, row.currentResidualValueUsd, row.currentAttributedValueUsd], [170, 60, 0, 230]);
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
  assert.equal(down.currentAttributedValueUsd, 140);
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

// Idle balance is not part of the current value, so a live value can never count it twice.
test("a pool with idle balance shows its live positions, with the idle apart", () => {
  const withResidual = { ...pool(), currentResidualValueUsd: 100 };
  const [row] = applyLivePoolValues([withResidual], result({ positions: [position("1", 150)], strategies: [strategy(60)] }), exposures);
  assert.deepEqual([row.currentManualValueUsd, row.currentStrategyValueUsd, row.currentResidualValueUsd, row.currentAttributedValueUsd], [150, 60, 100, 210]);
  assert.deepEqual(row.coverageReasonCodes, ["live_current_value"]);
});

test("range and status are updated even when the position cannot be priced", () => {
  const [row] = applyLivePoolValues([pool()], result({ positions: [position("1", null, { inRange: false })], strategies: [strategy(60)] }), exposures);
  assert.equal(row.currentManualValueUsd, 100);
  assert.deepEqual([row.isInRange, row.status], [false, "inactive"]);
  assert.deepEqual([row.positions.manualDeposits[0].isInRange, row.positions.manualDeposits[0].valueUsd], [false, 100]);
});

test("every overlaid value carries the moment it was observed", () => {
  const [live] = applyLivePoolValues([pool()], result({ positions: [position("1", 150)], strategies: [strategy(60)] }), exposures);
  assert.equal(live.currentValueAsOf, CAPTURED);
  const [down] = applyLivePoolValues([pool()], null, exposures);
  assert.equal(down.currentValueAsOf, "2026-12-01");
  const dated = exposure("s1", { coveredEndDayUtc: "2026-12-01" });
  const [fresh] = applyLiveStrategyValues([dated] as never[], result({ strategies: [strategy(60)] }, "stale")) as Array<{ currentValueAsOf?: string | null }>;
  assert.equal(fresh.currentValueAsOf, CAPTURED);
  const [fallback] = applyLiveStrategyValues([dated] as never[], null) as Array<{ currentValueAsOf?: string | null }>;
  assert.equal(fallback.currentValueAsOf, "2026-12-01");
});

test("a basic pool takes the live value of the wallet's pool shares", () => {
  const basic = {
    ...pool(),
    positions: { manualDeposits: [{ depositId: `8453:basic_amm:${POOL}`, status: "staked", valueUsd: 100, isInRange: true }], automatedStrategies: [] },
    currentStrategyValueUsd: 0,
    currentAttributedValueUsd: 100,
  };
  const snapshot = {
    chainId: 8453,
    basicPositions: [{ pool: POOL, token0: "0xa", token1: "0xb", amount0Raw: "2000000", amount1Raw: "3000000" }],
    tokenInfo: { "0xa": { decimals: 6, price: { usd: 10 } }, "0xb": { decimals: 6, price: { usd: 1 } } },
  };
  const [row] = applyLivePoolValues([basic], result(snapshot), []);
  assert.equal(row.currentAttributedValueUsd, 23);
  assert.equal(row.positions.manualDeposits[0].valueUsd, 23);
  assert.equal(row.isInRange, true);
  assert.deepEqual(row.coverageReasonCodes, ["live_current_value"]);
});

test("an open pool reports its value change and its IL apart from rewards", () => {
  const token = "0x00000000000000000000000000000000000000e1";
  const held = {
    ...pool(),
    valueChangeBasisKnown: true, capitalEnteredUsd: 100, capitalWithdrawnUsd: 0,
    valueChangeUsd: null as number | null, impermanentLossUsd: null as number | null,
    positions: {
      manualDeposits: [{
        depositId: `8453:${NPM}:1`, status: "open_active", valueUsd: 100, isInRange: true,
        holdLifecycle: [{ eventType: "mint_position", signedTokenDeltas: [{ tokenAddress: token, direction: "out", amountFormatted: "10" }] }],
      }],
      automatedStrategies: [],
    },
  };
  const [row] = applyLivePoolValues([held], result({ positions: [position("1", 80)], tokenInfo: { [token]: { price: { usd: 9 } } } }), []);

  assert.equal(row.valueChangeUsd, -20);
  assert.equal(row.impermanentLossUsd, -10);
  assert.equal(row.totalRewardsUsd, 9);
});

test("stored pools are compared with the live positions of the same read", () => {
  const rows = [{ ...pool(), poolId: "8453:pool" }];
  const agreeing = compareLivePositions(rows, result({ positions: [position("1", 150)], strategies: [strategy(60)] }), exposures);
  assert.deepEqual(agreeing, []);

  const drifted = compareLivePositions(rows, result({ positions: [position("2", 20)], strategies: [strategy(60)] }), exposures);
  assert.deepEqual(drifted, [
    `8453:${NPM}:1: shown open but not held on-chain`,
    `8453:${NPM}:2: held on-chain but not in the books`,
    "8453:pool: pool shows 160, live positions are 80",
  ]);

  assert.deepEqual(compareLivePositions(rows, null, exposures), ["live positions could not be read"]);
});

test("a live position the books do not have yet leaves the value change unavailable", () => {
  const booked = { ...pool(), valueChangeBasisKnown: true, capitalEnteredUsd: 100, capitalWithdrawnUsd: 0, positions: { manualDeposits: pool().positions.manualDeposits, automatedStrategies: [] } };
  const changeOf = (live: object) => (applyLivePoolValues([booked], result(live), [])[0] as { valueChangeUsd?: number | null }).valueChangeUsd;

  assert.equal(changeOf({ positions: [position("1", 120)] }), 20);
  assert.equal(changeOf({ positions: [position("1", 120), position("2", 100)] }), null);
  assert.equal(changeOf({ positions: [position("1", 120)], strategies: [strategy(100)] }), null);
});

test("reconciliation does not pass on a partly read wallet or an unbooked strategy", () => {
  const partial = compareLivePositions([], result({ reasonCodes: ["wallet_enumeration_unavailable:aero"] }), []);
  assert.match(partial.join(), /partly read/);

  assert.match(compareLivePositions([], result({ strategies: [strategy(100)] }), []).join(), /not in the books/);
  assert.match(compareLivePositions([], result({}), exposures).join(), /not held/);
});

test("reconciliation does not pass when basic positions could not be read", () => {
  for (const code of ["basic_position_discovery_unavailable", "basic_position_read_incomplete"]) {
    assert.match(compareLivePositions([], result({ reasonCodes: [code] }), []).join(), /partly read/);
  }
});
