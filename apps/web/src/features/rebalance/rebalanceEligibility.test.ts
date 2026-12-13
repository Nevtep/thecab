import assert from "node:assert/strict";
import test from "node:test";

import { getRebalanceChain } from "@/chains/rebalance";

import { rebalanceTarget } from "./rebalanceEligibility";

const npm = getRebalanceChain(8453)!.positionManager;
const row = { chainId: 8453, walletAddress: "0xAA", tokenId: "42", positionContractAddress: npm.toUpperCase().replace("0X", "0x") };

test("only Aero CL positions of a chain with rebalance contracts get the button", () => {
  assert.deepEqual(rebalanceTarget(row), { chainId: 8453, walletAddress: "0xaa", tokenId: "42" });
  assert.equal(rebalanceTarget({ ...row, tokenId: null }), null, "no NFT, nothing to rebalance");
  assert.equal(rebalanceTarget({ ...row, chainId: 10 }), null, "no rebalance contracts on that chain");
  assert.equal(rebalanceTarget({ ...row, positionContractAddress: "0x827922686190790b37229fd06084350e74485b72" }), null, "another position manager");
  assert.equal(rebalanceTarget({ ...row, positionContractAddress: null }), null, "unknown position manager");
});

test("a pool deposit opens its rebalance from the deposit identity chainId:positionManager:tokenId", async () => {
  const { depositRebalanceTarget } = await import("./rebalanceEligibility");
  assert.deepEqual(depositRebalanceTarget({ depositId: `8453:${npm}:7506091`, walletAddress: "0xAA", status: "staked" }), { chainId: 8453, walletAddress: "0xaa", tokenId: "7506091" });
  assert.equal(depositRebalanceTarget({ depositId: `8453:${npm}:7506091`, walletAddress: "0xaa", status: "closed" }), null);
  assert.equal(depositRebalanceTarget({ depositId: "8453:basic_amm:0x0000000000000000000000000000000000000001", walletAddress: "0xaa", status: "open" }), null);
  assert.equal(depositRebalanceTarget({ depositId: "dep-1", walletAddress: "0xaa", status: "open" }), null);
});
