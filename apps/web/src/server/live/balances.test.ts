import assert from "node:assert/strict";
import test from "node:test";

import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";

import { MULTICALL3_ADDRESS } from "./multicall";
import { readLiveTokenBalances } from "./balances";

const WALLET = "0x00000000000000000000000000000000000000a1";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

test("the native coin is read with Multicall3 getEthBalance, not balanceOf on the sentinel address", async () => {
  const seen: Array<{ target: string; functionName: string; args?: readonly unknown[] }> = [];
  const result = await readLiveTokenBalances({
    chainId: 8453, walletAddress: WALLET, block: 10n, tokens: [NATIVE_TOKEN_ADDRESS, USDC],
    multicall: async ({ calls }) => {
      seen.push(...calls);
      return calls.map((call) => ({ status: "success" as const, value: call.functionName === "getEthBalance" ? 7n : 5n }));
    },
  });
  assert.deepEqual(seen.map((call) => [call.target.toLowerCase(), call.functionName]), [
    [MULTICALL3_ADDRESS.toLowerCase(), "getEthBalance"],
    [USDC, "balanceOf"],
  ]);
  assert.deepEqual(seen[0]?.args, [WALLET]);
  assert.deepEqual(result, { balances: { [NATIVE_TOKEN_ADDRESS]: "7", [USDC]: "5" }, reasonCodes: [] });
});
