import assert from "node:assert/strict";
import test from "node:test";

import { applyLivePoolValues, compareLivePositions } from "./overlay";

const POOL = "0x00000000000000000000000000000000000000b1";
const NPM = "0x00000000000000000000000000000000000000a1";
const CAPTURED = "2026-12-07T00:00:00.000Z";

const position = (tokenId: string, principalUsd: number | null, extra: object = {}) => ({
  chainId: 8453, positionManager: NPM, tokenId, pool: POOL, closed: false, inRange: true, valuation: { principalUsd }, ...extra,
});
const result = (snapshot: object, status = "ok") =>
  ({ status, ageSeconds: 0, snapshot: { capturedAt: CAPTURED, positions: [], reasonCodes: [], ...snapshot } }) as never;

const pool = () => ({
  poolAddress: POOL, status: "active" as const, isInRange: true as boolean | null,
  currentManualValueUsd: 100, currentStrategyValueUsd: 40, currentResidualValueUsd: 0, currentAttributedValueUsd: 140, coveredEndDayUtc: "2026-12-01", currentValueAsOf: null as string | null,
  totalRewardsUsd: 9, coverageStatus: "full" as const, coverageReasonCodes: [] as string[],
  positions: {
    manualDeposits: [{ depositId: `8453:${NPM}:1`, status: "open_active", valueUsd: 100, isInRange: true }],
    automatedStrategies: [{ exposureId: "s1", valueUsd: 40 }],
  },
});

test("a pool header sums live deposits and keeps a booked strategy value, which is never read live", () => {
  const [row] = applyLivePoolValues([pool()], result({ positions: [position("1", 150, { inRange: false }), position("2", 20)] }));
  assert.deepEqual([row.currentManualValueUsd, row.currentStrategyValueUsd, row.currentResidualValueUsd, row.currentAttributedValueUsd], [170, 40, 0, 210]);
  assert.equal(row.totalRewardsUsd, 9);
  assert.equal(row.isInRange, false);
  assert.equal(row.status, "inactive");
  assert.equal(row.positions.manualDeposits[0].valueUsd, 150);
  assert.equal(row.positions.automatedStrategies[0].valueUsd, 40);
  assert.deepEqual(row.coverageReasonCodes, ["live_current_value"]);
  assert.equal(row.currentValueAsOf, "2026-12-01");
});

test("deposits that cannot be read live keep their persisted value and are flagged, never zero", () => {
  for (const live of [
    result({ positions: [] }), // persisted deposit not found
    result({ positions: [position("1", null)] }),
    result({ positions: [position("1", 150)], reasonCodes: ["staked_enumeration_incomplete:aero"] }),
    null,
  ]) {
    const [row] = applyLivePoolValues([pool()], live);
    assert.deepEqual([row.currentManualValueUsd, row.currentStrategyValueUsd], [100, 40]);
    assert.equal(row.coverageStatus, "partial");
    assert.ok(row.coverageReasonCodes.includes("live_value_unavailable"));
  }
});

test("a pool with only strategy history is left as stored", () => {
  const history = { ...pool(), currentStrategyValueUsd: 0, positions: { manualDeposits: [], automatedStrategies: [{ exposureId: "s1", valueUsd: 0 }] } };
  assert.deepEqual(applyLivePoolValues([history], result({})), [history]);
});

// Idle balance is not part of the current value, so a live value can never count it twice.
test("a pool with idle balance shows its live positions, with the idle apart", () => {
  const withResidual = { ...pool(), currentResidualValueUsd: 100 };
  const [row] = applyLivePoolValues([withResidual], result({ positions: [position("1", 150)] }));
  assert.deepEqual([row.currentManualValueUsd, row.currentStrategyValueUsd, row.currentResidualValueUsd, row.currentAttributedValueUsd], [150, 40, 100, 190]);
  assert.deepEqual(row.coverageReasonCodes, ["live_current_value"]);
});

test("range and status are updated even when the position cannot be priced", () => {
  const [row] = applyLivePoolValues([pool()], result({ positions: [position("1", null, { inRange: false })] }));
  assert.equal(row.currentManualValueUsd, 100);
  assert.deepEqual([row.isInRange, row.status], [false, "inactive"]);
  assert.deepEqual([row.positions.manualDeposits[0].isInRange, row.positions.manualDeposits[0].valueUsd], [false, 100]);
});

test("every overlaid value carries the moment it was observed", () => {
  const manualOnly = { ...pool(), currentStrategyValueUsd: 0 };
  const [live] = applyLivePoolValues([manualOnly], result({ positions: [position("1", 150)] }));
  assert.equal(live.currentValueAsOf, CAPTURED);
  const [down] = applyLivePoolValues([manualOnly], null);
  assert.equal(down.currentValueAsOf, "2026-12-01");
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
  const [row] = applyLivePoolValues([basic], result(snapshot));
  assert.equal(row.currentAttributedValueUsd, 23);
  assert.equal(row.positions.manualDeposits[0].valueUsd, 23);
  assert.equal(row.isInRange, true);
  assert.deepEqual(row.coverageReasonCodes, ["live_current_value"]);
});

test("an open pool reports its value change and its IL apart from rewards", () => {
  const token = "0x00000000000000000000000000000000000000e1";
  const held = {
    ...pool(),
    valueChangeBasisKnown: true, capitalEnteredUsd: 100, capitalWithdrawnUsd: 0, currentStrategyValueUsd: 0,
    valueChangeUsd: null as number | null, impermanentLossUsd: null as number | null,
    positions: {
      manualDeposits: [{
        depositId: `8453:${NPM}:1`, status: "open_active", valueUsd: 100, isInRange: true,
        holdLifecycle: [{ eventType: "mint_position", signedTokenDeltas: [{ tokenAddress: token, direction: "out", amountFormatted: "10" }] }],
      }],
      automatedStrategies: [],
    },
  };
  const [row] = applyLivePoolValues([held], result({ positions: [position("1", 80)], tokenInfo: { [token]: { price: { usd: 9 } } } }));

  assert.equal(row.valueChangeUsd, -20);
  assert.equal(row.impermanentLossUsd, -10);
  assert.equal(row.totalRewardsUsd, 9);
});

test("stored pools are compared with the live positions of the same read", () => {
  const rows = [{ ...pool(), currentStrategyValueUsd: 0, poolId: "8453:pool" }];
  assert.deepEqual(compareLivePositions(rows, result({ positions: [position("1", 150)] })), []);

  assert.deepEqual(compareLivePositions(rows, result({ positions: [position("2", 20)] })), [
    `8453:${NPM}:1: shown open but not held on-chain`,
    `8453:${NPM}:2: held on-chain but not in the books`,
    "8453:pool: pool shows 100, live positions are 20",
  ]);

  assert.deepEqual(compareLivePositions(rows, null), ["live positions could not be read"]);
});

test("a live position the books do not have yet leaves the value change unavailable", () => {
  const booked = { ...pool(), valueChangeBasisKnown: true, capitalEnteredUsd: 100, capitalWithdrawnUsd: 0, currentStrategyValueUsd: 0, positions: { manualDeposits: pool().positions.manualDeposits, automatedStrategies: [] } };
  const changeOf = (live: object) => (applyLivePoolValues([booked], result(live))[0] as { valueChangeUsd?: number | null }).valueChangeUsd;

  assert.equal(changeOf({ positions: [position("1", 120)] }), 20);
  assert.equal(changeOf({ positions: [position("1", 120), position("2", 100)] }), null);
});

test("reconciliation does not pass on a partly read wallet", () => {
  const partial = compareLivePositions([], result({ reasonCodes: ["wallet_enumeration_unavailable:aero"] }));
  assert.match(partial.join(), /partly read/);
});

test("reconciliation does not pass when basic positions could not be read", () => {
  for (const code of ["basic_position_discovery_unavailable", "basic_position_read_incomplete"]) {
    assert.match(compareLivePositions([], result({ reasonCodes: [code] })).join(), /partly read/);
  }
});

test("reconciliation compares live positions with the manual value, not with booked strategy value", () => {
  const rows = [{ ...pool(), poolId: "8453:pool" }];

  assert.deepEqual(compareLivePositions(rows, result({ positions: [position("1", 150)] })), []);
});


test("a pool whose open deposit a complete live read does not find says the deposit is no longer held", () => {
  const [missing] = applyLivePoolValues([pool()], result({ positions: [] }));
  assert.deepEqual(missing.coverageReasonCodes, ["live_value_unavailable", "live_position_not_held"]);
  assert.deepEqual([missing.currentManualValueUsd, missing.currentValueAsOf], [100, "2026-12-01"]);

  const [unread] = applyLivePoolValues([pool()], result({ positions: [], reasonCodes: ["wallet_enumeration_unavailable:aero"] }));
  assert.deepEqual(unread.coverageReasonCodes, ["live_value_unavailable"]);
  const [unpriced] = applyLivePoolValues([pool()], result({ positions: [position("1", null)] }));
  assert.deepEqual(unpriced.coverageReasonCodes, ["live_value_unavailable"]);
});

test("a pool says a deposit left only when a fresh read holds no position with its identity", () => {
  const reasons = (snapshot: object, status = "ok") => applyLivePoolValues([pool()], result(snapshot, status))[0].coverageReasonCodes;
  // Owned NFT whose pool could not be resolved, or with no liquidity left: still held.
  assert.ok(!reasons({ positions: [position("1", null, { pool: null })] }).includes("live_position_not_held"));
  assert.ok(!reasons({ positions: [position("1", 0, { closed: true })] }).includes("live_position_not_held"));
  // A stale fallback keeps the uncertainty.
  assert.ok(!reasons({ positions: [] }, "stale").includes("live_position_not_held"));
});
