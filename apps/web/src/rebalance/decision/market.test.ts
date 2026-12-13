import assert from "node:assert/strict";
import test from "node:test";

import { buildMarket, exitTime, pairSeries } from "./market";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 1);
const usd = (time: number, price: number) => ({ pricedAt: new Date(time), priceUsd: String(price) });

test("the pair series divides token0 by token1 USD prices of the same instant only", () => {
  const series = pairSeries(
    [usd(START, 3000), usd(START + HOUR, 3100), usd(START + 2 * HOUR, 3200)],
    [usd(START, 1), usd(START + 2 * HOUR, 2)],
  );
  assert.deepEqual(series, [{ time: START, price: 3000 }, { time: START + 2 * HOUR, price: 1600 }]);
});

test("the market reads 24 h volatility from 1h closes and 7 d from 4h closes, with their as-of time", () => {
  const hours = 24 * 8;
  const token0 = Array.from({ length: hours + 1 }, (_, index) => usd(START + index * HOUR, index % 2 ? 101 : 100));
  const token1 = token0.map((row) => usd(row.pricedAt.getTime(), 1));
  const market = buildMarket({ hourly: { token0, token1 }, daily: { token0: [], token1: [] }, now: new Date(START + hours * HOUR + 30 * 60_000) });
  assert.equal(market.volatility.day.status, "ok");
  assert.equal(market.volatility.week.status, "ok");
  if (market.volatility.day.status !== "ok" || market.volatility.week.status !== "ok") return;
  assert.ok(Math.abs(market.volatility.day.sigmaAnnual - Math.log(1.01) * Math.sqrt(24 * 365)) < 1e-9);
  // 4h closes sit on even hours: every one is 100, so the 7 d window has no movement.
  assert.equal(market.volatility.week.sigmaAnnual, 0);
  assert.equal(market.volatility.day.asOf, new Date(START + hours * HOUR).toISOString());
  assert.equal(market.candles.h1.at(-1)?.time, START + hours * HOUR);
  assert.ok(market.candles.h1.at(-1)?.bollinger);
});

test("without stored hourly prices both windows are unavailable", () => {
  const market = buildMarket({ hourly: { token0: [], token1: [] }, daily: { token0: [], token1: [] }, now: new Date(START) });
  assert.deepEqual(market.volatility.day, { status: "unavailable", reasonCode: "price_history_incomplete" });
  assert.deepEqual(market.bands, { h1: null, h4: null });
});

test("the exit time is the first stored hour after the last one inside the range", () => {
  const points = [100, 105, 108, 95, 94].map((price, index) => ({ time: START + index * HOUR, price }));
  assert.deepEqual(exitTime(points, { lower: 100, upper: 110 }, START), { exitedAt: START + 3 * HOUR, reasonCode: null });
  assert.deepEqual(exitTime(points.slice(3), { lower: 100, upper: 110 }, START), { exitedAt: null, reasonCode: "exit_before_stored_history" });
  assert.deepEqual(exitTime(points.slice(0, 3), { lower: 100, upper: 110 }, START), { exitedAt: null, reasonCode: "exit_after_stored_history" });
});

test("the exit is searched only within the deposit's lifetime", () => {
  const points = [105, 108, 95, 94, 93].map((price, index) => ({ time: START + index * HOUR, price }));
  const range = { lower: 100, upper: 110 };
  // Minted out of range at hour 2: the earlier in-range hours belong to before the position existed.
  assert.deepEqual(exitTime(points, range, START + 2 * HOUR), { exitedAt: null, reasonCode: "never_in_range_since_opening" });
  // Opened before the oldest stored hour: the exit may lie before the stored history.
  assert.deepEqual(exitTime(points.slice(2), range, START), { exitedAt: null, reasonCode: "exit_before_stored_history" });
  assert.deepEqual(exitTime(points, range, null), { exitedAt: null, reasonCode: "opened_at_unavailable" });
});

test("an exit whose next stored close is not the following hour is unavailable", () => {
  const points = [100, 105, 108, 95, 94].map((price, index) => ({ time: START + index * HOUR, price }));
  const gap = [...points.slice(0, 3), ...points.slice(4)];
  assert.deepEqual(exitTime(gap, { lower: 100, upper: 110 }, START), { exitedAt: null, reasonCode: "price_history_incomplete" });
});

test("a window whose newest stored hour is older than 6 hours counts as missing (spec 020, Q5)", () => {
  const hours = 24 * 8;
  const token0 = Array.from({ length: hours + 1 }, (_, index) => usd(START + index * HOUR, index % 2 ? 101 : 100));
  const token1 = token0.map((row) => usd(row.pricedAt.getTime(), 1));
  const newest = START + hours * HOUR;
  const at = (offset: number) => buildMarket({ hourly: { token0, token1 }, daily: { token0: [], token1: [] }, now: new Date(newest + offset) });
  // Exactly 6 hours old still describes the current state.
  assert.equal(at(6 * HOUR).volatility.day.status, "ok");
  assert.equal(at(6 * HOUR).volatility.week.status, "ok");
  // Older than that, both windows are missing with their own reason; the chart candles stay.
  const stale = at(6 * HOUR + 60_000);
  assert.deepEqual(stale.volatility.day, { status: "unavailable", reasonCode: "volatility_window_stale" });
  assert.deepEqual(stale.volatility.week, { status: "unavailable", reasonCode: "volatility_window_stale" });
  assert.ok(stale.candles.h1.length > 0);
});
