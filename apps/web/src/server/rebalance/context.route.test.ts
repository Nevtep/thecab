import assert from "node:assert/strict";
import { mock, test } from "node:test";

let sessionWallet: string | null = null;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ get: (name: string) => (name === "cab_authenticated_address" && sessionWallet ? { value: sessionWallet } : undefined) }),
  },
});
process.env.CAB_WALLET_AUTH_MODE = "PROD";

type Route = typeof import("./context.route");
const handleRebalanceContextRequest: Route["handleRebalanceContextRequest"] = async (...args) =>
  (await import("./context.route")).handleRebalanceContextRequest(...args);

const WALLET = "0x00000000000000000000000000000000000000a1";
const url = (query: string) => new Request(`http://localhost/api/rebalance/context?${query}`);

test("the context route reads for the session wallet and serializes big numbers", async () => {
  sessionWallet = WALLET;
  const seen: unknown[] = [];
  const response = await handleRebalanceContextRequest(url(`walletAddress=${WALLET}&chainId=8453&tokenId=42`), {
    readContext: async (input) => {
      seen.push(input);
      return { status: "ok", liquidity: [{ tickLower: 0, tickUpper: 10, liquidity: 5n }] } as never;
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(seen, [{ walletAddress: WALLET, chainId: 8453, tokenId: 42n }]);
  assert.deepEqual(await response.json(), { status: "ok", liquidity: [{ tickLower: 0, tickUpper: 10, liquidity: "5" }] });

  const failed = await handleRebalanceContextRequest(url(`walletAddress=${WALLET}&chainId=8453&tokenId=42`), {
    readContext: async () => ({ status: "error", code: "NOT_OWNER" }),
  });
  assert.equal(failed.status, 422);
  assert.deepEqual(await failed.json(), { code: "NOT_OWNER" });
});

test("bad queries are 400 and other sessions 401, with nothing read", async () => {
  let read = false;
  const readContext = async () => { read = true; return { status: "error", code: "NOT_OWNER" } as const; };
  sessionWallet = WALLET;
  assert.equal((await handleRebalanceContextRequest(url(`walletAddress=${WALLET}&chainId=8453&tokenId=x`), { readContext })).status, 400);
  assert.equal((await handleRebalanceContextRequest(url(`walletAddress=0x1&chainId=8453&tokenId=1`), { readContext })).status, 400);
  sessionWallet = "0x00000000000000000000000000000000000000b2";
  assert.equal((await handleRebalanceContextRequest(url(`walletAddress=${WALLET}&chainId=8453&tokenId=42`), { readContext })).status, 401);
  assert.equal(read, false);
});
