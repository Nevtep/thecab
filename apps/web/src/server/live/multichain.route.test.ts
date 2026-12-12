import assert from "node:assert/strict";
import { mock, test } from "node:test";

// The real wallet guard (`server/auth/walletAuth.ts`) in production mode, with the session cookie mocked.
let sessionWallet: string | null = null;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ get: (name: string) => (name === "cab_authenticated_address" && sessionWallet ? { value: sessionWallet } : undefined) }),
  },
});
process.env.CAB_WALLET_AUTH_MODE = "PROD";

const handleWalletChainsRequest: typeof import("./multichain.route").handleWalletChainsRequest = async (...args) =>
  (await import("./multichain.route")).handleWalletChainsRequest(...args);

const WALLET = "0x00000000000000000000000000000000000000A1";
const OTHER = "0x00000000000000000000000000000000000000b2";
const request = (wallet: string) => new Request(`http://localhost/api/wallet/chains?walletAddress=${wallet}`);
const neverRead = async () => { throw new Error("unreachable"); };

test("the chains route returns every chain's holdings for the authenticated wallet", async () => {
  sessionWallet = WALLET.toLowerCase();
  const asked: string[] = [];
  const response = await handleWalletChainsRequest(request(WALLET), {
    getHoldings: async ({ walletAddress }) => {
      asked.push(walletAddress);
      return { walletAddress, chains: [], totals: { valueUsd: null, coverage: "partial", unavailableChainIds: [] } };
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(asked, [WALLET.toLowerCase()]);
  assert.equal((await response.json()).walletAddress, WALLET.toLowerCase());
});

test("without a session no chain is read and the answer is 401", async () => {
  sessionWallet = null;
  let called = false;
  const response = await handleWalletChainsRequest(request(WALLET), { getHoldings: async () => { called = true; return neverRead(); } });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { code: "UNAUTHORIZED" });
  assert.equal(called, false);
});

test("a session of another wallet cannot read this one: 401", async () => {
  sessionWallet = OTHER;
  let called = false;
  const response = await handleWalletChainsRequest(request(WALLET), { getHoldings: async () => { called = true; return neverRead(); } });
  assert.equal(response.status, 401);
  assert.equal(called, false);
});

test("an invalid wallet is rejected before any chain is read", async () => {
  sessionWallet = WALLET.toLowerCase();
  let called = false;
  const response = await handleWalletChainsRequest(new Request("http://localhost/api/wallet/chains?walletAddress=nope"), {
    getHoldings: async () => { called = true; return neverRead(); },
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "VALIDATION_FAILED");
  assert.equal(called, false);
});

test("an unexpected failure answers 500 without details", async () => {
  sessionWallet = WALLET.toLowerCase();
  const response = await handleWalletChainsRequest(request(WALLET), { getHoldings: async () => { throw new Error("secret detail"); } });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { code: "WALLET_CHAINS_FAILED" });
});
