import assert from "node:assert/strict";
import test from "node:test";

import { formatDecimalAmount, formatExactDecimalAmount, formatUsdValue, formatMoney } from "@/i18n/formatters";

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

test("a money amount smaller than the shown precision is not displayed as zero", () => {
  const money = { amountRaw: "356", decimals: 18, amount: "0.000000000000000356", usd: null, usdStatus: "unavailable" as const, coverage: "partial" as const, reasonCodes: [] };

  assert.deepEqual(formatMoney(money, "en", "n/a"), { amount: "<0.000001", usd: "n/a" });
});

test("an exact decimal keeps every significant digit, so a tiny difference never reads as zero", () => {
  assert.equal(formatExactDecimalAmount("0.000000000000000001", "en-US", "-"), "0.000000000000000001");
  assert.equal(formatExactDecimalAmount("-0.000000000000000001", "en-US", "-"), "-0.000000000000000001");
  assert.equal(formatExactDecimalAmount("1234567.100000000000000001", "en-US", "-"), "1,234,567.100000000000000001");
  assert.equal(formatExactDecimalAmount("1234.500", "es-AR", "-"), "1.234,5");
  assert.equal(formatExactDecimalAmount("0", "en-US", "-"), "0");
  assert.equal(formatExactDecimalAmount(null, "en-US", "-"), "-");
  assert.equal(formatExactDecimalAmount("1e-18", "en-US", "-"), "-");
});
