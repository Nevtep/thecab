import assert from "node:assert/strict";
import test, { mock } from "node:test";

const WALLET = "0x00000000000000000000000000000000000000aa";
const TOKEN = "0x0000000000000000000000000000000000000d01";

test("a balance the provider could not read is counted, never taken as zero", async () => {
  mock.module("@/server/providers/alchemy/rpc", {
    namedExports: {
      alchemyRpc: async (method: string) => {
        if (method === "alchemy_getTokenBalances") {
          return { address: WALLET, tokenBalances: [{ contractAddress: TOKEN, tokenBalance: null }, { contractAddress: "0x0000000000000000000000000000000000000d02", tokenBalance: "0x1", error: "boom" }] };
        }
        if (method === "eth_getBalance") return "0x0";
        throw new Error(`unexpected ${method}`);
      },
    },
  });
  const { getAlchemyWalletTokens } = await import("@/server/providers/alchemy/getWalletTokens");
  const { result, failedBalanceCount } = await getAlchemyWalletTokens(WALLET, 8453);
  assert.deepEqual(result, []);
  assert.equal(failedBalanceCount, 2);
  mock.reset();
});
