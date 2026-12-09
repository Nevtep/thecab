import assert from "node:assert/strict";
import test from "node:test";

import { basicPoolMetadata } from "./engine-v2-classification.task";

const AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const POOL = "0x00000000000000000000000000000000000000a1";
const unstake = (movements: Array<Record<string, unknown>>) => basicPoolMetadata({
  chainId: 8453,
  eventType: "manual_gauge_unstake",
  decodedFunction: "withdraw",
  decodedArgs: ["1"],
  movements,
  tx: { hash: "0x1" },
});

test("a basic gauge withdraw names the LP token it returns as the pool", () => {
  assert.equal(unstake([{ assetType: "erc20", direction: "in", tokenAddress: POOL }])?.poolAddress, POOL);
});

test("a concentrated gauge withdraw returns the position NFT, so the reward is not a pool", () => {
  assert.equal(unstake([
    { assetType: "erc20", direction: "in", tokenAddress: AERO },
    { assetType: "erc721", direction: "in", tokenAddress: "0xnpm", tokenId: "7" },
  ]), null);
});
