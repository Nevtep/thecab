import assert from "node:assert/strict";
import test from "node:test";

import { toBalanceCheck } from "@/server/overview/balanceCheck";

const token = (tokenSymbol: string, status: string) => ({
  tokenAddress: `0x${tokenSymbol}`, tokenSymbol, status,
  rebuiltDecimal: "1", onChainDecimal: status === "differs" ? "2" : null, differenceDecimal: status === "differs" ? "1" : null,
  rebuiltRaw: "1", onChainRaw: status === "differs" ? "2" : null, differenceRaw: status === "differs" ? "1" : null,
});

test("the balance check lists differences before unreadable tokens", () => {
  const check = toBalanceCheck([
    token("ETH", "on_chain_unavailable"),
    { status: "differs", block: "9", matchCount: 4, differsCount: 2, unavailableCount: 1 },
    token("WETH", "differs"),
    token("USDC", "differs"),
  ]);

  assert.equal(check?.status, "differs");
  assert.equal(check?.block, "9");
  assert.deepEqual(check?.tokens.map((item) => item.tokenSymbol), ["USDC", "WETH", "ETH"]);
});

test("there is no balance check before an analysis stored one", () => {
  assert.equal(toBalanceCheck(null), null);
  assert.equal(toBalanceCheck([]), null);
});

test("the balance check says how many transactions had no confirmed receipt", () => {
  const summary = { status: "unavailable", block: "9", matchCount: 1, differsCount: 0, unavailableCount: 0 };
  assert.equal(toBalanceCheck([{ ...summary, unconfirmedReceiptCount: 3 }])?.unconfirmedReceiptCount, 3);
  assert.equal(toBalanceCheck([summary])?.unconfirmedReceiptCount, 0);
});

test("the balance check says how many wallet-sent transactions had no fee data", () => {
  const summary = { status: "unavailable", block: "9", matchCount: 0, differsCount: 0, unavailableCount: 0 };
  const check = toBalanceCheck([{ ...summary, missingFeeCount: 2 }, token("ETH", "rebuilt_incomplete"), token("USDC", "differs")]);
  assert.equal(check?.missingFeeCount, 2);
  assert.deepEqual(check?.tokens.map((item) => item.tokenSymbol), ["USDC", "ETH"]);
  assert.equal(toBalanceCheck([summary])?.missingFeeCount, 0);
});
