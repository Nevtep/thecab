import assert from "node:assert/strict";
import { mock, test } from "node:test";

let sessionWallet: string | null = null;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ get: (name: string) => (name === "cab_authenticated_address" && sessionWallet ? { value: sessionWallet } : undefined) }),
  },
});
process.env.CAB_WALLET_AUTH_MODE = "PROD";

type Route = typeof import("./plan.route");
const handleRebalancePlanRequest: Route["handleRebalancePlanRequest"] = async (...args) =>
  (await import("./plan.route")).handleRebalancePlanRequest(...args);

const WALLET = "0x00000000000000000000000000000000000000a1";
const body = {
  walletAddress: WALLET,
  chainId: 8453,
  tokenId: "42",
  tickLower: -62200,
  tickUpper: -61300,
  slippageBps: 50,
  maxImpactBps: 100,
  funds: [{ token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", amount: "1000" }],
  expectedSqrtPriceX96: "79228162514264337593543950336",
};
const post = (payload: unknown) => new Request("http://localhost/api/rebalance/plan", { method: "POST", body: JSON.stringify(payload) });

test("the plan route parses the request, builds for the session wallet and serializes big numbers", async () => {
  sessionWallet = WALLET;
  const seen: unknown[] = [];
  const response = await handleRebalancePlanRequest(post(body), {
    buildPlan: async (request) => {
      seen.push(request);
      return { status: "error", code: "INVALID_RANGE" };
    },
  });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { code: "INVALID_RANGE" });
  assert.deepEqual(seen, [{
    ...body,
    tokenId: 42n,
    funds: [{ token: body.funds[0].token, amount: 1000n }],
    expectedSqrtPriceX96: 79228162514264337593543950336n,
  }]);

  const ok = await handleRebalancePlanRequest(post(body), {
    buildPlan: async () => ({ status: "ready", tokenId: 42n, nested: { values: [1n] } }) as never,
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { status: "ready", tokenId: "42", nested: { values: ["1"] } });
});

test("invalid bodies are 400 and nothing is built", async () => {
  sessionWallet = WALLET;
  let built = false;
  const buildPlan = async () => { built = true; return { status: "error", code: "INVALID_RANGE" } as const; };
  for (const payload of [
    { ...body, slippageBps: 0 },
    { ...body, slippageBps: 501 },
    { ...body, tokenId: "-1" },
    { ...body, funds: [{ token: "0x1", amount: "1" }] },
    { ...body, tickLower: 1.5 },
  ]) {
    const response = await handleRebalancePlanRequest(post(payload), { buildPlan });
    assert.equal(response.status, 400, JSON.stringify(payload));
  }
  assert.equal(built, false);
});

test("another session's wallet or none gets 401 and nothing is read", async () => {
  let built = false;
  const buildPlan = async () => { built = true; return { status: "error", code: "INVALID_RANGE" } as const; };
  sessionWallet = null;
  assert.equal((await handleRebalancePlanRequest(post(body), { buildPlan })).status, 401);
  sessionWallet = "0x00000000000000000000000000000000000000b2";
  assert.equal((await handleRebalancePlanRequest(post(body), { buildPlan })).status, 401);
  assert.equal(built, false);
});
