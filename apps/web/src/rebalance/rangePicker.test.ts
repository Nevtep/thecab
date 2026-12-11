import assert from "node:assert/strict";
import test from "node:test";

import { dragEdge, editDisplayedEdge, rangeShortcut, stepDisplayedEdge } from "./rangePicker";
import { fullRange, isValidRange, rangePrices } from "./tickMath";

const pool = { tick: 1234, tickSpacing: 100, decimals0: 18, decimals1: 6 };

test("shortcuts always land on valid ticks", () => {
  const current = { tickLower: 0, tickUpper: 1000 };
  const now = rangeShortcut("current_width", { ...pool, current, dailyMove: null });
  assert.deepEqual(now, { tickLower: 700, tickUpper: 1700 }, "same width, centred on the price");
  assert.deepEqual(rangeShortcut("one_tick", { ...pool, current, dailyMove: null }), { tickLower: 1100, tickUpper: 1400 });
  assert.deepEqual(rangeShortcut("full", { ...pool, current, dailyMove: null }), fullRange(100));
  const daily = rangeShortcut("daily_move", { ...pool, current, dailyMove: 0.05 });
  assert.ok(daily && isValidRange(daily, 100));
  assert.ok(daily && daily.tickLower <= 1234 - 500 && daily.tickUpper >= 1234 + 487);
  assert.equal(rangeShortcut("daily_move", { ...pool, current, dailyMove: null }), null, "no history, no shortcut");
});

test("dragging moves the nearer edge to the pointer's valid tick and never empties the range", () => {
  const range = { tickLower: 0, tickUpper: 1000 };
  assert.deepEqual(dragEdge(range, 180, 100), { tickLower: 200, tickUpper: 1000 });
  assert.deepEqual(dragEdge(range, 1460, 100), { tickLower: 0, tickUpper: 1500 });
  assert.deepEqual(dragEdge({ tickLower: 0, tickUpper: 200 }, 90, 100, "upper"), { tickLower: 0, tickUpper: 100 });
  assert.deepEqual(dragEdge({ tickLower: 0, tickUpper: 200 }, -40, 100, "upper"), { tickLower: 0, tickUpper: 100 });
});

test("the displayed minimum and maximum map to the right tick when the quote is inverted", () => {
  const range = { tickLower: 0, tickUpper: 1000 };
  assert.deepEqual(stepDisplayedEdge(range, "min", 1, false, 100), { tickLower: 100, tickUpper: 1000 });
  // Inverted: the shown minimum is 1 / price(upper); raising it lowers the upper tick.
  assert.deepEqual(stepDisplayedEdge(range, "min", 1, true, 100), { tickLower: 0, tickUpper: 900 });
  assert.deepEqual(stepDisplayedEdge(range, "max", 1, true, 100), { tickLower: -100, tickUpper: 1000 });

  const shown = rangePrices(range, 18, 6, true);
  const edited = editDisplayedEdge(range, "max", shown.upper, true, 18, 6, 100);
  assert.deepEqual(edited, range, "typing the shown price back keeps the range");
  assert.equal(editDisplayedEdge(range, "min", -1, false, 18, 6, 100), null);
});
