import assert from "node:assert/strict";
import test from "node:test";

import { buildRebalanceContextPath, getRebalanceContextQueryOptions } from "./rebalance.queries";

test("the context query is keyed and requested by chain, wallet and token id", () => {
  const position = { chainId: 8453, walletAddress: "0xaa", tokenId: "42" };
  assert.equal(buildRebalanceContextPath(position), "/api/rebalance/context?walletAddress=0xaa&chainId=8453&tokenId=42");
  assert.deepEqual(getRebalanceContextQueryOptions(position).queryKey, ["rebalance-context", 8453, "0xaa", "42"]);
});
