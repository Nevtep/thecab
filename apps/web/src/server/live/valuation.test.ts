import assert from "node:assert/strict";
import test from "node:test";

import type { Address } from "viem";

import type { LivePosition } from "./positions";
import { toDecimalNumber, valuePositions, type TokenInfo } from "./valuation";

const T0 = "0x0000000000000000000000000000000000000d00" as Address; // 18 decimals
const T1 = "0x0000000000000000000000000000000000000d01" as Address; // 6 decimals

function position(overrides: Partial<LivePosition> = {}): LivePosition {
  return {
    chainId: 8453, protocolVersion: "aero", positionManager: T0, tokenId: "1", custody: "wallet", gauge: null, pool: null,
    token0: T0, token1: T1, tickSpacing: 100, tickLower: -1, tickUpper: 1, liquidity: "1", currentTick: 0,
    amount0: (2n * 10n ** 18n).toString(), amount1: (3_000_000n).toString(), inRange: true, closed: false,
    pendingFees: { amount0: (10n ** 17n).toString(), amount1: "500000" }, pendingEmissionsRaw: null, reasonCodes: [], ...overrides,
  };
}
const info = (p0: number | null, p1: number | null): Map<string, TokenInfo> => new Map([
  [T0.toLowerCase(), { decimals: 18, price: p0 === null ? null : { usd: p0, lastUpdatedAt: null } }],
  [T1.toLowerCase(), { decimals: 6, price: p1 === null ? null : { usd: p1, lastUpdatedAt: null } }],
]);

test("both prices: principal and fees are valued per token address with each token's decimals", () => {
  const [v] = valuePositions([position()], info(2000, 1));
  assert.equal(v.principalUsd, 2 * 2000 + 3);
  assert.equal(v.pendingFeesUsd, 0.1 * 2000 + 0.5);
  assert.deepEqual(v.reasonCodes, []);
});

test("one price missing: the value is null with a reason code, never 0 or derived", () => {
  const [v] = valuePositions([position()], info(2000, null));
  assert.equal(v.principalUsd, null);
  assert.deepEqual(v.reasonCodes, [`price_unavailable:${T1.toLowerCase()}`]);
});

test("no prices: everything unavailable; a zero-amount side needs no price", () => {
  const [none] = valuePositions([position()], info(null, null));
  assert.equal(none.principalUsd, null);
  assert.equal(none.reasonCodes.length, 2);
  const [oneSided] = valuePositions([position({ amount0: "0", pendingFees: null })], info(null, 1));
  assert.equal(oneSided.principalUsd, 3);
});

test("unknown decimals are reported, and exact conversion keeps 8 decimals", () => {
  const [v] = valuePositions([position()], new Map());
  assert.equal(v.principalUsd, null);
  assert.ok(v.reasonCodes.some((c) => c.startsWith("decimals_unavailable")));
  assert.equal(toDecimalNumber(123456789n, 6), 123.456789);
});
