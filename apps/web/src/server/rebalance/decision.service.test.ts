import assert from "node:assert/strict";
import test from "node:test";

import { deposit, deps, input, LAST } from "./__fixtures__/decisionReference";
import { readDecision } from "./decision.service";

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
  assert.deepEqual(view.whereYouStand.capitalBreakEven, { value: null, reasonCodes: ["break_even_price_not_implemented"] });
  near(view.rewardRate.perDayUsd, 294, 1);
});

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
    readTokenUsd: async () => ({ usd: null, reasonCodes: ["quote_price_unavailable"] }),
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

test("a deposit of another position or chain is refused, and live read errors pass through", async () => {
  assert.deepEqual(await readDecision({ ...input, tokenId: 1n }, deps()), { status: "error", code: "DEPOSIT_MISMATCH" });
  assert.deepEqual(await readDecision(input, deps({ readState: async () => ({ status: "error", code: "NOT_OWNER" }) })), { status: "error", code: "NOT_OWNER" });
});
