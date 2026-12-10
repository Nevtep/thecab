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
