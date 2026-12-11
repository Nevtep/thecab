import assert from "node:assert/strict";
import test from "node:test";

import { badgeDeps, deposit, deps, input, LAST, live, MANAGER, NOW, snapshotWith } from "./__fixtures__/decisionReference";
import { readDecision, readDecisionBadges } from "./decision.service";

const near = (actual: number | null | undefined, expected: number, tolerance: number) => {
  assert.ok(typeof actual === "number", `value is unavailable (${actual})`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
};

test("the panel shows the exit side, the distance to the nearest edge and when the price left (FR-001)", async () => {
  const view = await readDecision(input, deps());
  assert.equal(view.status, "ok");
  if (view.status !== "ok") return;
  assert.equal(view.position.inRange, false);
  assert.equal(view.position.exitSide, "below");
  near(view.position.distancePct, 0.0049, 0.0002);
  assert.equal(view.position.exitedAt, new Date(LAST).toISOString());
  near(view.position.amounts.amount0, 23.833, 0.001);
  assert.equal(view.position.amounts.amount1, 0);
});

test("where you stand reproduces the reference case: −$789, +$129 and 1,170 AERO worth $383 (FR-002)", async () => {
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  near(view.whereYouStand.resultVsCapitalUsd.withAero.value, -789, 1);
  near(view.whereYouStand.resultVsCapitalUsd.withoutAero.value, -1172, 1);
  near(view.whereYouStand.differenceVsHoldingUsd.value, 129, 1);
  near(view.whereYouStand.pendingAero.usd, 383, 1);
  // The deposit screen's own capital break-even, or why it has none: the fixture was never read for it.
  assert.deepEqual(view.whereYouStand.capitalBreakEven, { value: null, reasonCodes: ["break_even_inputs_not_materialized"] });
  near(view.rewardRate.perDayUsd, 294, 1);
});

test("where you stand shows the capital and asset break-even the deposit screen shows", async () => {
  const capitalBreakEven = { basis: "current", volatileAddress: "0xv", volatileSymbol: "VOL", entryUsd: 36_021, rewardsUsd: 0, breakEvenPriceUsd: 2_100, currentPriceUsd: 1_900, moveNeededPct: 0.1, resultUsd: null, status: "not_covered", reasonCodes: [] };
  const assetBreakEven = { volatileAddress: "0xv", breakEvenPriceUsd: null, currentPriceUsd: 1_900, differenceAtCurrentUsd: null, marginPct: null, direction: null, status: "unavailable", reasonCodes: ["asset_break_even_open_deposit"], components: null };
  const view = await readDecision(input, deps({ readDeposit: async () => ({ ...deposit, capitalBreakEven, assetBreakEven } as never) }));
  assert.ok(view.status === "ok");
  assert.deepEqual(view.whereYouStand.capitalBreakEven, { value: 2_100, reasonCodes: [] });
  assert.deepEqual(view.whereYouStand.assetBreakEven, { value: null, reasonCodes: ["asset_break_even_open_deposit"] });
  // The price is the volatile asset's, so the response names that asset, not the pool's first token.
  assert.deepEqual(view.whereYouStand.breakEvenAsset, { address: "0xv", symbol: "VOL" });
});

test("the break-even asset is the one the deposit block names, found in the pool when only its address is known", async () => {
  const byAddress = await readDecision(input, deps({ readDeposit: async () => ({ ...deposit, capitalBreakEven: { volatileAddress: USDC_ADDRESS_OF(deposit), breakEvenPriceUsd: 1, status: "covered", reasonCodes: [] } } as never) }));
  assert.ok(byAddress.status === "ok");
  assert.deepEqual(byAddress.whereYouStand.breakEvenAsset, { address: USDC_ADDRESS_OF(deposit), symbol: "USDC" });
  const none = await readDecision(input, deps());
  assert.ok(none.status === "ok");
  assert.deepEqual(none.whereYouStand.breakEvenAsset, { address: null, symbol: null });
});

function USDC_ADDRESS_OF(source: typeof deposit) {
  return source.token1Address!.toLowerCase();
}

test("the market and model use the stored 24 h volatility and badge the position near the range (FR-003, FR-012)", async () => {
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  assert.equal(view.market.volatility.day.status, "ok");
  near(view.decision.sigma.day, 0.81, 1e-6);
  assert.equal(view.badge.kind, "near_range");
  near(view.badge.kind === "near_range" ? view.badge.touch24h : null, 0.908, 0.002);
});

test("the history compares the user's other closed positions in the pool and marks fewer than 10 as a hint (FR-009)", async () => {
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  assert.equal(view.history.closedCount, 1);
  assert.equal(view.history.isHint, true);
  const [row] = view.history.rows;
  near(row.widthPct, 0.1, 1e-12);
  near(row.durationDays, 2.5, 1e-12);
  near(row.coverageAchieved, 0.5, 1e-12);
  assert.equal(row.netLpResultUsd, -50);
  assert.equal(row.volatilityAtEntry, null);
  assert.ok(row.reasonCodes.includes("price_history_incomplete"));
});

test("missing price, volatility and reward rate leave the numbers unavailable with reasons (FR-010)", async () => {
  const view = await readDecision(input, deps({
    readPrices: async () => [],
    readLive: async () => {
      const result = snapshotWith([live.position]);
      if (result.status === "ok") result.snapshot.tokenInfo = { ...result.snapshot.tokenInfo, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": { decimals: 6, price: null } };
      return result;
    },
    readDeposit: async () => ({ ...deposit, aeroBreakEven: { ...deposit.aeroBreakEven!, aeroEarned: { claimed: null, pending: null, total: null, claimedIsLowerBound: false }, reasonCodes: ["earned_shared_across_gauge_positions"] } }),
  }));
  assert.ok(view.status === "ok");
  assert.equal(view.rewardRate.perDayUsd, null);
  assert.deepEqual(view.rewardRate.reasonCodes, ["earned_shared_across_gauge_positions"]);
  assert.equal(view.position.valueUsd, null);
  assert.equal(view.decision.sigmaStar, null);
  assert.deepEqual(view.badge, { kind: "unavailable", reasonCodes: ["reward_rate_unavailable", "volatility_unavailable", "quote_price_unavailable"] });
  assert.equal(view.position.exitedAt, null);
});

test("the deposit and live position must match chain, position manager and token ID (FR-001)", async () => {
  const other = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
  // Same chain and token ID under another manager: not this position.
  const sameIdOtherManager = snapshotWith([{ ...live.position, positionManager: other }]);
  assert.deepEqual(await readDecision(input, deps({ readLive: async () => sameIdOtherManager })), { status: "error", code: "POSITION_UNAVAILABLE" });
  // The deposit read must be the requested one.
  assert.deepEqual(
    await readDecision(input, deps({ readDeposit: async () => ({ ...deposit, depositId: `8453:${other}:7203233` }) })),
    { status: "error", code: "DEPOSIT_MISMATCH" },
  );
  assert.deepEqual(await readDecision({ ...input, chainId: 10 }, deps()), { status: "error", code: "DEPOSIT_MISMATCH" });
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  assert.equal(view.identity.positionManager, MANAGER);
});

test("the live state comes from the shared cached reader, with the last-good copy and its age when the RPC fails", async () => {
  const stale = await readDecision(input, deps({ readLive: async () => snapshotWith([live.position], "stale") }));
  assert.ok(stale.status === "ok");
  assert.deepEqual(stale.live, { source: "last_good", ageSeconds: 900, blockNumber: "100", capturedAt: new Date(NOW.getTime() - 30_000).toISOString() });
  // A stale quote price is never used.
  assert.equal(stale.position.valueUsd, null);
  assert.deepEqual(await readDecision(input, deps({ readLive: async () => ({ status: "unavailable", error: "x" }) })), { status: "error", code: "LIVE_STATE_UNAVAILABLE" });
});

test("the capital result is spec 018's known value change, unavailable with the deposit's coverage reasons", async () => {
  const view = await readDecision(input, deps({
    readDeposit: async () => ({ ...deposit, totalReturnPct: null, coverageReasonCodes: ["position_cost_incomplete"] }),
  }));
  assert.ok(view.status === "ok");
  assert.deepEqual(view.whereYouStand.resultVsCapitalUsd.withoutAero, { value: null, reasonCodes: ["position_cost_incomplete"] });
  assert.equal(view.whereYouStand.resultVsCapitalUsd.withAero.value, null);
  assert.ok(view.whereYouStand.resultVsCapitalUsd.withAero.reasonCodes.includes("position_cost_incomplete"));
});

test("the exit is searched only after the deposit opened", async () => {
  // Opened one hour before the latest close, which is already outside: no in-range close in its lifetime.
  const view = await readDecision(input, deps({ readDeposit: async () => ({ ...deposit, openedAt: new Date(LAST - 1800_000).toISOString() }) }));
  assert.ok(view.status === "ok");
  assert.equal(view.position.exitedAt, null);
  assert.equal(view.position.exitReasonCode, "never_in_range_since_opening");
});

test("badges of every open concentrated deposit come from one live, deposits and hourly price read", async () => {
  let priceReads = 0;
  const rows = await readDecisionBadges({ chainId: 8453, walletAddress: input.walletAddress, widenDistancePct: 0.02 }, badgeDeps({
    readOpenDeposits: async () => [deposit as never, { ...deposit, depositId: `8453:${MANAGER}:1`, poolKind: "cl" } as never, { ...deposit, depositId: "8453:pool:x", poolKind: "basic" } as never],
    readPrices: async (priceInput) => { priceReads += 1; assert.equal(priceInput.resolution, "hourly"); return (await badgeDeps().readPrices(priceInput)); },
  }));
  assert.equal(priceReads, 1);
  assert.deepEqual(rows.map((row) => [row.depositId, row.badge?.kind ?? ("code" in row ? row.code : null)]), [
    [input.depositId, "near_range"],
    [`8453:${MANAGER}:1`, "POSITION_UNAVAILABLE"],
  ]);
  // The batch badge is the panel's badge.
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  assert.deepEqual(rows[0]!.badge, view.badge);
});

test("a deposit of another position or chain is refused, and live read errors pass through", async () => {
  assert.deepEqual(await readDecision({ ...input, depositId: `8453:${MANAGER}:1` }, deps()), { status: "error", code: "DEPOSIT_MISMATCH" });
  assert.deepEqual(await readDecision(input, deps({ readLive: async () => snapshotWith([]) })), { status: "error", code: "POSITION_UNAVAILABLE" });
});
