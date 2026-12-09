import assert from "node:assert/strict";
import test, { mock } from "node:test";

const WALLET = "0x00000000000000000000000000000000000000aa";
const TOKEN = "0x0000000000000000000000000000000000000d01";

test("wallet tokens come from Alchemy balances and metadata with no invented spam or price signal", async () => {
  const calls: string[] = [];
  mock.module("@/server/providers/alchemy/rpc", {
    namedExports: {
      alchemyRpc: async (method: string) => {
        calls.push(method);
        if (method === "alchemy_getTokenBalances") {
          return { address: WALLET, tokenBalances: [{ contractAddress: TOKEN, tokenBalance: "0x0de0b6b3a7640000" }, { contractAddress: "0x0000000000000000000000000000000000000d02", tokenBalance: "0x0" }] };
        }
        if (method === "eth_getBalance") return "0x1bc16d674ec80000";
        if (method === "alchemy_getTokenMetadata") return { name: "Token", symbol: "TKN", decimals: 18, logo: "https://logo" };
        throw new Error(`unexpected ${method}`);
      },
    },
  });
  const { getAlchemyWalletTokens } = await import("@/server/providers/alchemy/getWalletTokens");
  const { result, truncated } = await getAlchemyWalletTokens(WALLET, 8453);

  assert.equal(truncated, false);
  assert.equal(result.length, 2); // native + the one non-zero ERC-20
  const native = result[0];
  assert.equal(native.native_token, true);
  assert.equal(native.balance_formatted, "2");
  const erc20 = result[1];
  assert.equal(erc20.token_address, TOKEN);
  assert.equal(erc20.symbol, "TKN");
  assert.equal(erc20.balance_formatted, "1");
  assert.equal(erc20.logo, "https://logo");
  assert.ok(!("possible_spam" in erc20) && !("verified_contract" in erc20) && !("usd_price" in erc20));
  assert.deepEqual([...new Set(calls)].sort(), ["alchemy_getTokenBalances", "alchemy_getTokenMetadata", "eth_getBalance"]);
  mock.reset();
});
