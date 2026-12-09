import assert from "node:assert/strict";
import test from "node:test";

import { toMoneyValue } from "@/server/money/money-value";
import { normalizeEngineV2RewardRow } from "@/server/rewards/rewards.repository";

test("an amount with decimals and price is complete", () => {
  assert.deepEqual(toMoneyValue({ amountRaw: "1500000", decimals: 6, usd: "1.5" }), {
    amountRaw: "1500000",
    decimals: 6,
    amount: "1.5",
    usd: "1.5",
    usdStatus: "priced",
    coverage: "full",
    reasonCodes: [],
  });
});

test("unknown decimals never turn raw units into an amount", () => {
  const money = toMoneyValue({ amountRaw: "1500000", decimals: null, usd: null });

  assert.equal(money.amount, null);
  assert.equal(money.usdStatus, "unavailable");
  assert.equal(money.coverage, "unavailable");
  assert.deepEqual(money.reasonCodes, ["unknownTokenDecimals", "missingTokenPrice"]);
});

test("an amount without a price is partial, and a stored scaled amount is kept", () => {
  assert.deepEqual(
    [toMoneyValue({ amount: "2.5", usd: null }), toMoneyValue({ amount: "2.5", usd: 0 })].map((money) => [money.amount, money.usd, money.coverage]),
    [["2.5", null, "partial"], ["2.5", "0", "full"]],
  );
});

test("a reward with unknown decimals carries no raw amount to show", () => {
  const row = normalizeEngineV2RewardRow({ rewardId: "r", chainId: 8453, amountRaw: "1500000", tokenAddress: "0x1", occurredAt: "2026-01-01T00:00:00.000Z" });

  assert.equal(row.tokenAmount, null);
  assert.equal(row.tokenAmountRaw, "1500000");
});
