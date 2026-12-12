import assert from "node:assert/strict";
import { mock, test } from "node:test";

let sessionWallet: string | null = null;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ get: (name: string) => (name === "cab_authenticated_address" && sessionWallet ? { value: sessionWallet } : undefined) }),
  },
});
process.env.CAB_WALLET_AUTH_MODE = "PROD";

type Route = typeof import("./decision.route");
const route = async () => import("./decision.route");

const WALLET = "0x00000000000000000000000000000000000000a1";
const DEPOSIT = "8453:0x827922686190790b37229fd06084350e74485b72:42";
const url = (query: string) => new Request(`http://localhost/api/rebalance/decision?${query}`);
const base = `walletAddress=${WALLET}&chainId=8453&depositId=${encodeURIComponent(DEPOSIT)}`;

test("the decision route reads for the session wallet with the chosen widening distance", async () => {
  const { handleRebalanceDecisionRequest } = await route();
  sessionWallet = WALLET;
  const seen: unknown[] = [];
  const response = await handleRebalanceDecisionRequest(url(`${base}&widenPct=3`), {
    readDecision: async (input) => {
      seen.push(input);
      return { status: "ok" } as never;
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(seen, [{ walletAddress: WALLET, chainId: 8453, depositId: DEPOSIT, widenDistancePct: 0.03 }]);
  const defaulted: unknown[] = [];
  await handleRebalanceDecisionRequest(url(base), { readDecision: async (input) => { defaulted.push(input); return { status: "ok" } as never; } });
  assert.equal((defaulted[0] as { widenDistancePct: number }).widenDistancePct, 0.02);
});

test("errors map to 422, 404 and 423, bad queries to 400 and other sessions to 401", async () => {
  const { handleRebalanceDecisionRequest } = await route();
  sessionWallet = WALLET;
  const fails = (message: string): NonNullable<Parameters<Route["handleRebalanceDecisionRequest"]>[1]>["readDecision"] => async () => {
    throw new Error(message);
  };
  const mismatch = await handleRebalanceDecisionRequest(url(base), { readDecision: async () => ({ status: "error", code: "DEPOSIT_MISMATCH" }) });
  assert.equal(mismatch.status, 422);
  assert.deepEqual(await mismatch.json(), { code: "DEPOSIT_MISMATCH" });
  assert.equal((await handleRebalanceDecisionRequest(url(base), { readDecision: fails("DEPOSITS_REQUEST_FAILED:DEPOSIT_NOT_FOUND") })).status, 404);
  assert.equal((await handleRebalanceDecisionRequest(url(base), { readDecision: fails("DEPOSITS_REQUEST_FAILED:ANALYSIS_REQUIRED") })).status, 423);
  assert.equal((await handleRebalanceDecisionRequest(url(base), { readDecision: fails("boom") })).status, 500);
  assert.equal((await handleRebalanceDecisionRequest(url(base), { readDecision: async () => ({ status: "error", code: "POSITION_UNAVAILABLE" }) })).status, 422);
  assert.equal((await handleRebalanceDecisionRequest(url(base), { readDecision: async () => ({ status: "error", code: "LIVE_STATE_UNAVAILABLE" }) })).status, 503);

  let read = false;
  const readDecision = async () => { read = true; return { status: "ok" } as never; };
  assert.equal((await handleRebalanceDecisionRequest(url(`${base}&widenPct=99`), { readDecision })).status, 400);
  assert.equal((await handleRebalanceDecisionRequest(url(`walletAddress=${WALLET}&chainId=8453`), { readDecision })).status, 400);
  assert.equal((await handleRebalanceDecisionRequest(url(`walletAddress=${WALLET}&chainId=8453&depositId=8453:pool:42`), { readDecision })).status, 400);
  sessionWallet = "0x00000000000000000000000000000000000000b2";
  assert.equal((await handleRebalanceDecisionRequest(url(base), { readDecision })).status, 401);
  assert.equal(read, false);
});

test("the quote price is used only from a fresh live read", async () => {
  const { liveTokenUsd } = await route();
  const snapshot = { tokenInfo: { "0xaa": { decimals: 6, price: { usd: 1, lastUpdatedAt: null } } } };
  assert.deepEqual(liveTokenUsd({ status: "ok", source: "live", snapshot, ageSeconds: 1 } as never, "0xAA"), { usd: 1, reasonCodes: [] });
  assert.deepEqual(liveTokenUsd({ status: "stale", source: "last_good", snapshot, ageSeconds: 99, error: "x" } as never, "0xaa"), { usd: null, reasonCodes: ["quote_price_stale"] });
  assert.deepEqual(liveTokenUsd(null, "0xaa"), { usd: null, reasonCodes: ["quote_price_unavailable"] });
  assert.deepEqual(liveTokenUsd({ status: "ok", source: "live", snapshot, ageSeconds: 1 } as never, "0xbb"), { usd: null, reasonCodes: ["quote_price_unavailable"] });
});

test("the badges route reads every badge of the session wallet in one call", async () => {
  const { handleRebalanceDecisionBadgesRequest } = await route();
  sessionWallet = WALLET;
  const seen: unknown[] = [];
  const badgesUrl = (query: string) => new Request(`http://localhost/api/rebalance/decision/badges?${query}`);
  const response = await handleRebalanceDecisionBadgesRequest(badgesUrl(`walletAddress=${WALLET}&chainId=8453`), {
    readBadges: async (input) => { seen.push(input); return [{ depositId: DEPOSIT, badge: null, code: "POSITION_UNAVAILABLE" }]; },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { badges: [{ depositId: DEPOSIT, badge: null, code: "POSITION_UNAVAILABLE" }] });
  assert.deepEqual(seen, [{ walletAddress: WALLET, chainId: 8453, widenDistancePct: 0.02 }]);
  sessionWallet = "0x00000000000000000000000000000000000000b2";
  assert.equal((await handleRebalanceDecisionBadgesRequest(badgesUrl(`walletAddress=${WALLET}&chainId=8453`), { readBadges: async () => [] })).status, 401);
});
