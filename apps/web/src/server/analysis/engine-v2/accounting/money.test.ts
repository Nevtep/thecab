import assert from "node:assert/strict";
import test from "node:test";

import { addDecimal, subtractDecimal, sumDecimals } from "@/server/analysis/engine-v2/accounting/money";

test("a million small additions do not drift", () => {
  let total = "0";
  for (let index = 0; index < 1_000_000; index += 1) total = addDecimal(total, "0.000001");
  assert.equal(total, "1");
});

test("adds and subtracts exactly, keeping the left side when the right one is unreadable", () => {
  assert.equal(addDecimal("0.1", "0.2"), "0.3");
  assert.equal(subtractDecimal("1000", "1000.000000000000000001"), "-0.000000000000000001");
  assert.equal(addDecimal("12345678901234567.89", "0.01"), "12345678901234567.9");
  assert.equal(addDecimal("1", "1e-7"), "1.0000001");
  assert.equal(addDecimal("5", null), "5");
  assert.equal(addDecimal("5", "n/a"), "5");
});

test("sumDecimals adds stored values exactly and skips missing ones", () => {
  assert.equal(sumDecimals(["0.1", "0.2", null, "", 1000000000000000]), "1000000000000000.3");
  assert.equal(sumDecimals([]), "0");
});
