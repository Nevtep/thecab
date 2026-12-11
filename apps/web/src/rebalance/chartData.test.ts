import assert from "node:assert/strict";
import test from "node:test";

import { liquidityProfile, pairPriceHistory, typicalDailyMove } from "./chartData";

test("the liquidity profile walks liquidityNet out from the active segment", () => {
  // Spacing 10, current tick 15 (segment [10, 20)), active L 100.
  const net = new Map<number, bigint>([[20, 50n], [30, -150n], [10, 40n], [0, 60n]]);
  const profile = liquidityProfile({ tick: 15, tickSpacing: 10, liquidity: 100n, segments: 2, liquidityNet: (tick) => net.get(tick) ?? 0n });
  assert.deepEqual(profile.map((segment) => [segment.tickLower, segment.liquidity]), [
    [-10, 0n],
    [0, 60n],
    [10, 100n],
    [20, 150n],
    [30, 0n],
  ]);
});

test("negative ticks floor to their segment", () => {
  const profile = liquidityProfile({ tick: -5, tickSpacing: 10, liquidity: 7n, segments: 0, liquidityNet: () => 0n });
  assert.deepEqual(profile, [{ tickLower: -10, tickUpper: 0, liquidity: 7n }]);
});

test("pool price history pairs the two tokens' stored USD prices by day", () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const history = pairPriceHistory(
    [{ pricedAt: day("2026-12-01"), priceUsd: "3000" }, { pricedAt: day("2026-12-02"), priceUsd: "3300" }, { pricedAt: day("2026-12-03"), priceUsd: "3100" }],
    [{ pricedAt: day("2026-12-01"), priceUsd: "1" }, { pricedAt: day("2026-12-03"), priceUsd: "1" }],
  );
  // token1 per token0; a day without both prices is left out, never interpolated.
  assert.deepEqual(history, [{ timestamp: "2026-12-01", price: 3000 }, { timestamp: "2026-12-03", price: 3100 }]);
});

test("the typical daily move is the median absolute change between consecutive days", () => {
  const points = [100, 110, 99, 99, 103.95].map((price, index) => ({ timestamp: `2026-12-0${index + 1}`, price }));
  // Changes: 10%, 10%, 0%, 5% -> median 7.5%.
  assert.ok(Math.abs((typicalDailyMove(points) ?? 0) - 0.075) < 1e-9);
  assert.equal(typicalDailyMove(points.slice(0, 1)), null);
});

test("changes across a missing day are not daily moves", () => {
  assert.equal(typicalDailyMove([{ timestamp: "2026-12-01", price: 100 }, { timestamp: "2026-12-11", price: 110 }]), null);
  const gap = [
    { timestamp: "2026-12-01", price: 100 },
    { timestamp: "2026-12-02", price: 101 },
    { timestamp: "2026-12-05", price: 150 },
  ];
  assert.ok(Math.abs((typicalDailyMove(gap) ?? 0) - 0.01) < 1e-9, "only Dec 1 -> Dec 2 counts");
});
