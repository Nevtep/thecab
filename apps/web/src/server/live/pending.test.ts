import assert from "node:assert/strict";
import test from "node:test";

import { depositPending, pendingContext, walletPending } from "./pending";
import type { LiveSnapshotResult } from "./snapshot";

const AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const metadata = new Map([
  [AERO, { symbol: "AERO", decimals: 18 }],
  [USDC, { symbol: "USDC", decimals: 6 }],
  [WETH, { symbol: "WETH", decimals: 18 }],
]);

const position = (tokenId: string, extra: object = {}) => ({
  chainId: 8453, positionManager: "0xNPM", tokenId, token0: WETH, token1: USDC, gauge: "0xgauge", closed: false,
  rewardToken: AERO, pendingEmissionsRaw: "1000000000000000000", pendingFees: { amount0: "0", amount1: "2500000" },
  reasonCodes: [], ...extra,
});

const result = (positions: object[], extra: object = {}) => ({
  status: "ok", source: "live", ageSeconds: 0,
  snapshot: { chainId: 8453, capturedAt: "2026-12-08T00:00:00.000Z", positions, locks: [], strategies: [], reasonCodes: [], ...extra },
}) as unknown as LiveSnapshotResult;

test("wallet pending adds up each token by kind", () => {
  const pending = walletPending(result([position("1"), position("2")]), metadata)!;

  assert.deepEqual(pending.items.map((item) => [item.kind, item.tokenSymbol, item.amount]), [["emissions", "AERO", 2], ["fees", "USDC", 5]]);
  assert.equal(pending.complete, true);
  assert.equal(pending.asOf, "2026-12-08T00:00:00.000Z");
});

test("a failed read marks the pending amounts as incomplete, never as zero", () => {
  const pending = walletPending(result([position("1", { pendingEmissionsRaw: null, reasonCodes: ["earned_unavailable"] })]), metadata)!;

  assert.deepEqual(pending.items.map((item) => item.kind), ["fees"]);
  assert.equal(pending.complete, false);
});

test("no snapshot means pending is unknown", () => {
  assert.equal(walletPending({ status: "unavailable", error: "rpc" }, metadata), null);
  assert.equal(walletPending(null, metadata), null);
});

test("a deposit shows only its own pending amounts and flags gauge-level emissions as shared", () => {
  const live = result([position("1", { pendingEmissionsRaw: null }), position("2")], {
    gaugeEmissions: [{ gauge: "0xgauge", rewardToken: AERO, amountRaw: "3000000000000000000", tokenIds: ["1", "3"] }],
  });

  const pending = depositPending(live, "8453:0xnpm:1", metadata)!;

  assert.deepEqual(pending.items.map((item) => [item.kind, item.amount, item.shared]), [["emissions", 3, true], ["fees", 2.5, false]]);
  assert.equal(depositPending(live, "8453:0xnpm:9", metadata), null);
});

test("positions that could not be enumerated leave pending incomplete", () => {
  for (const code of ["wallet_enumeration_unavailable:aero", "staked_enumeration_incomplete:aero", "gauge_discovery_incomplete:aero",
    "enumeration_limit_reached:aero", "position_read_failed:aero", "lock_enumeration_unavailable:aero"]) {
    assert.equal(walletPending(result([], { reasonCodes: [code] }), metadata)!.complete, false, code);
  }
});

test("snapshot decimals survive a failed token lookup", async () => {
  const live = result([position("1")], { tokenInfo: { [AERO]: { decimals: 18, price: null }, [USDC]: { decimals: 6, price: null } } });

  const context = await pendingContext(live, 8453, async () => { throw new Error("rpc"); });

  assert.deepEqual(walletPending(live, context.metadata)!.items.map((item) => item.amount), [1, 2.5]);
});

test("emissions covered by a gauge total are not counted twice", () => {
  const live = result([position("1"), position("2", { pendingEmissionsRaw: null })], {
    gaugeEmissions: [{ gauge: "0xgauge", rewardToken: AERO, amountRaw: "3000000000000000000", tokenIds: ["1", "2"] }],
  });

  assert.deepEqual(walletPending(live, metadata)!.items.filter((item) => item.kind === "emissions").map((item) => item.amount), [3]);
  assert.deepEqual(
    depositPending(live, "8453:0xnpm:1", metadata)!.items.filter((item) => item.kind === "emissions").map((item) => [item.amount, item.shared]),
    [[1, false]],
  );
});

test("a tiny pending amount is not reported as zero", () => {
  const pending = walletPending(result([position("1", { pendingEmissionsRaw: "1000000000", pendingFees: null })]), metadata)!;

  assert.equal(pending.items[0]?.amount, 1e-9);
});
