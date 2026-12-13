import assert from "node:assert/strict";
import { mock, test } from "node:test";

// The real wallet guard in production mode, with the session cookie mocked.
let sessionWallet: string | null = null;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ get: (name: string) => (name === "cab_authenticated_address" && sessionWallet ? { value: sessionWallet } : undefined) }),
  },
});
process.env.CAB_WALLET_AUTH_MODE = "PROD";

const load = () => import("./wallet-result.route");

const WALLET = "0x00000000000000000000000000000000000000A1";
const OTHER = "0x00000000000000000000000000000000000000b2";
const unreachable = async (): Promise<never> => { throw new Error("unreachable"); };

test("GET returns the wallet result of the authenticated wallet for the requested range", async () => {
  const { handleWalletResultRequest } = await load();
  sessionWallet = WALLET.toLowerCase();
  const asked: unknown[] = [];
  const response = await handleWalletResultRequest(
    new Request(`http://localhost/api/wallet/overview/wallet-result?walletAddress=${WALLET}&chainId=8453&range=90d`),
    { getResult: async (input) => { asked.push(input); return { chainId: 8453 } as never; } },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { chainId: 8453 });
  assert.deepEqual(asked, [{ walletAddress: WALLET.toLowerCase(), chainId: 8453, range: "90d" }]);
});

test("GET and POST refuse another wallet than the session's", async () => {
  const { handleWalletResultRequest, handleReferenceAssetUpdate } = await load();
  sessionWallet = WALLET.toLowerCase();
  const get = await handleWalletResultRequest(new Request(`http://localhost/x?walletAddress=${OTHER}&chainId=8453`), { getResult: unreachable });
  assert.equal(get.status, 401);
  const post = await handleReferenceAssetUpdate(
    new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ walletAddress: OTHER, chainId: 8453, assetKey: "USD" }) }),
    { write: unreachable },
  );
  assert.equal(post.status, 401);
});

test("POST stores a reference asset that is USD or can be priced on the chain", async () => {
  const { handleReferenceAssetUpdate } = await load();
  sessionWallet = WALLET.toLowerCase();
  const written: unknown[] = [];
  const write = async (input: unknown) => { written.push(input); };
  const post = (body: unknown) => handleReferenceAssetUpdate(new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) }), { write });

  assert.equal((await post({ walletAddress: WALLET, chainId: 8453, assetKey: "BTC" })).status, 200);
  assert.equal((await post({ walletAddress: WALLET, chainId: 8453, assetKey: "USD" })).status, 200);
  assert.equal((await post({ walletAddress: WALLET, chainId: 1, assetKey: "BTC" })).status, 400);
  assert.equal((await post({ walletAddress: WALLET, chainId: 8453, assetKey: "DOGE" })).status, 400);
  assert.deepEqual(written, [
    { walletAddress: WALLET.toLowerCase(), chainId: 8453, assetKey: "BTC" },
    { walletAddress: WALLET.toLowerCase(), chainId: 8453, assetKey: "USD" },
  ]);
});
