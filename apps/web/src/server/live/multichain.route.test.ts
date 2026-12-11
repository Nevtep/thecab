import assert from "node:assert/strict";
import test from "node:test";

import { handleWalletChainsRequest } from "./multichain.route";

const WALLET = "0x00000000000000000000000000000000000000A1";

test("the chains route returns every chain's holdings for the wallet", async () => {
  const asked: string[] = [];
  const response = await handleWalletChainsRequest(new Request(`http://localhost/api/wallet/chains?walletAddress=${WALLET}`), {
    getHoldings: async ({ walletAddress }) => {
      asked.push(walletAddress);
      return { walletAddress: walletAddress.toLowerCase(), chains: [], totals: { valueUsd: null, coverage: "partial", unavailableChainIds: [] } };
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(asked, [WALLET.toLowerCase()]);
  assert.equal((await response.json()).walletAddress, WALLET.toLowerCase());
});

test("an invalid wallet is rejected before any chain is read", async () => {
  let called = false;
  const response = await handleWalletChainsRequest(new Request("http://localhost/api/wallet/chains?walletAddress=nope"), {
    getHoldings: async () => { called = true; throw new Error("unreachable"); },
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "VALIDATION_FAILED");
  assert.equal(called, false);
});

test("an unexpected failure answers 500 without details", async () => {
  const response = await handleWalletChainsRequest(new Request(`http://localhost/api/wallet/chains?walletAddress=${WALLET}`), {
    getHoldings: async () => { throw new Error("secret detail"); },
  });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { code: "WALLET_CHAINS_FAILED" });
});
