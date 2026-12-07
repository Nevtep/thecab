import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { encodeFunctionResult, parseAbi } from "viem";

const OK = "0x00000000000000000000000000000000000000f1";
const BROKEN = "0x00000000000000000000000000000000000000f2";
const TOKEN = "0x00000000000000000000000000000000000000d0";
const abi = parseAbi([
  "function token0() view returns (address)",
  "function previewMint(uint256) view returns (uint256,uint256)",
]);
const addressResult = encodeFunctionResult({ abi, functionName: "token0", result: TOKEN });
const decimals = `0x${"6".padStart(64, "0")}`;
const symbol = encodeFunctionResult({ abi: parseAbi(["function symbol() view returns (string)"]), functionName: "symbol", result: "TKN" });
const amounts = encodeFunctionResult({ abi, functionName: "previewMint", result: [1n, 1n] });
const emptyArray = `0x${"20".padStart(64, "0")}${"0".repeat(64)}`;

test("a held wrapper that cannot be read leaves the strategy read partial", async () => {
  mock.module("@/server/providers/alchemy", { namedExports: { getCurrentTokenPricesByAddress: async () => ({ data: [{ address: TOKEN, prices: [{ currency: "usd", value: "1" }] }] }) } });
  mock.module("@/server/providers/alchemy/rpc", {
    namedExports: {
      alchemyRpc: async (_method: string, [call]: [{ to: string; data: string }]) => {
        if (call.to === BROKEN) throw new Error("execution reverted");
        if (call.data.startsWith("0x0dfe1681") || call.data.startsWith("0xd21220a7") || call.data.startsWith("0x16f0115b")) return addressResult;
        if (call.to === OK && call.data.length === 10) return emptyArray;
        if (call.data.startsWith("0x313ce567")) return decimals;
        if (call.data.startsWith("0x95d89b41")) return symbol;
        return amounts;
      },
    },
  });
  const { readMellowStrategyPositions } = await import("@/server/protocol-positions/readMellowStrategyPositions");
  const result = await readMellowStrategyPositions({
    chainId: 8453,
    walletAddress: "0x00000000000000000000000000000000000000aa",
    walletTokens: [OK, BROKEN].map((token_address) => ({ token_address, symbol: "mvs:x", balance: "10" })),
  });
  assert.equal(result.rows.length, 1);
  assert.notEqual(result.rows[0].valueUsd, null);
  assert.equal(result.providerPartial, true);
});
