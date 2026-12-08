import assert from "node:assert/strict";
import test from "node:test";

import { formatDecimalAmount } from "@/i18n/formatters";

test("formats a decimal string with at most six decimals", () => {
  assert.equal(formatDecimalAmount("3551.996071846856958365", "en-US", "-"), "3,551.996072");
});

test("returns the fallback for a missing or unreadable amount", () => {
  assert.equal(formatDecimalAmount(null, "en-US", "-"), "-");
  assert.equal(formatDecimalAmount("", "en-US", "-"), "-");
  assert.equal(formatDecimalAmount("n/a", "en-US", "-"), "-");
});
