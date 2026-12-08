import assert from "node:assert/strict";
import test from "node:test";

import { formatDecimalAmount, formatUsdValue } from "@/i18n/formatters";

test("formats a decimal string with at most six decimals", () => {
  assert.equal(formatDecimalAmount("3551.996071846856958365", "en-US", "-"), "3,551.996072");
});

test("returns the fallback for a missing or unreadable amount", () => {
  assert.equal(formatDecimalAmount(null, "en-US", "-"), "-");
  assert.equal(formatDecimalAmount("", "en-US", "-"), "-");
  assert.equal(formatDecimalAmount("n/a", "en-US", "-"), "-");
});

test("one money formatter takes numbers and stored decimals and never invents a zero", () => {
  assert.equal(formatUsdValue("1234.5", "en", "n/a"), "$1,234.50");
  assert.equal(formatUsdValue(0, "en", "n/a"), "$0.00");
  assert.equal(formatUsdValue(null, "en", "n/a"), "n/a");
  assert.equal(formatUsdValue("", "en", "n/a"), "n/a");
  assert.equal(formatUsdValue("abc", "en", "n/a"), "n/a");
  assert.equal(formatDecimalAmount("1.234567", "en", "n/a", { maximumFractionDigits: 2 }), "1.23");
});
