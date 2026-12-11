import assert from "node:assert/strict";
import test from "node:test";

import enRebalance from "@/i18n/locales/en/rebalance.json";

import {
  createLatestGate,
  rebuildRequest,
  REBALANCE_ERROR_CODES,
  buildPlanRequest,
  explorerTxUrl,
  parseFundAmount,
  rebalanceErrorKey,
  tokenAmount,
} from "./rebalance.mappers";

test("fund amounts are parsed exactly in token units and never above the free balance", () => {
  assert.deepEqual(parseFundAmount("1.5", 6, 2_000_000n), { status: "ok", amount: 1_500_000n });
  assert.deepEqual(parseFundAmount("0,25", 18, 10n ** 18n), { status: "ok", amount: 25n * 10n ** 16n });
  assert.deepEqual(parseFundAmount("", 6, 1n), { status: "ok", amount: 0n }, "empty adds nothing; nothing is assumed");
  assert.deepEqual(parseFundAmount("3", 6, 2_000_000n), { status: "exceeds" });
  assert.deepEqual(parseFundAmount("1.1234567", 6, 10n ** 9n), { status: "invalid" });
  assert.deepEqual(parseFundAmount("-1", 6, 10n ** 9n), { status: "invalid" });
});

test("the plan request carries the chain, the range and only the funds switched on", () => {
  const request = buildPlanRequest({
    chainId: 8453,
    walletAddress: "0xAA",
    tokenId: "42",
    range: { tickLower: -100, tickUpper: 100 },
    slippageBps: 50,
    maxImpactBps: 100,
    addFunds: false,
    funds: [{ token: "0xt0", amount: 5n }],
  });
  assert.deepEqual(request, { chainId: 8453, walletAddress: "0xaa", tokenId: "42", tickLower: -100, tickUpper: 100, slippageBps: 50, maxImpactBps: 100, funds: [] });
  const withFunds = buildPlanRequest({ chainId: 8453, walletAddress: "0xaa", tokenId: "42", range: { tickLower: -100, tickUpper: 100 }, slippageBps: 50, maxImpactBps: 100, addFunds: true, funds: [{ token: "0xt0", amount: 5n }, { token: "0xt1", amount: 0n }], expectedSqrtPriceX96: "123" });
  assert.deepEqual(withFunds.funds, [{ token: "0xt0", amount: "5" }]);
  assert.equal(withFunds.expectedSqrtPriceX96, "123");
});

test("every error code the API returns has a translated message, and unknown ones fall back", () => {
  for (const code of REBALANCE_ERROR_CODES) {
    assert.ok((enRebalance.errors as Record<string, string>)[code], `missing errors.${code}`);
    assert.equal(rebalanceErrorKey(code), `errors.${code}`);
  }
  assert.equal(rebalanceErrorKey("SOMETHING_NEW"), "errors.UNKNOWN");
  assert.equal(rebalanceErrorKey(new Error("PRICE_MOVED")), "errors.UNKNOWN", "blockers are not API errors");
  assert.equal(rebalanceErrorKey(new Error("NOT_OWNER")), "errors.NOT_OWNER");
});

test("raw amounts become decimal strings and transactions link to the chain's explorer", () => {
  assert.equal(tokenAmount("1500000", 6), "1.5");
  assert.equal(tokenAmount(null, 6), null);
  assert.equal(explorerTxUrl(8453, "0xabc"), "https://basescan.org/tx/0xabc");
});

test("wallet errors become rebalance codes: a rejection is not a failure of the plan", async () => {
  const { walletErrorCode } = await import("./rebalance.mappers");
  const { UserRejectedRequestError } = await import("viem");
  assert.equal(walletErrorCode(new UserRejectedRequestError(new Error("denied"))), "USER_REJECTED");
  const wrapped = Object.assign(new Error("Request failed"), { cause: { code: 4001 } });
  assert.equal(walletErrorCode(wrapped), "USER_REJECTED");
  assert.equal(walletErrorCode(new Error("NOT_OWNER")), "NOT_OWNER");
  assert.equal(walletErrorCode("boom"), "UNKNOWN");
});

test("the browser re-checks every transaction of a plan against the allow-list before the wallet sees it", async () => {
  const { guardPlanTx } = await import("./rebalance.mappers");
  const { getRebalanceChain } = await import("@/chains/rebalance");
  const chain = getRebalanceChain(8453)!;
  const plan = {
    chainId: 8453,
    tokenId: "42",
    pool: { address: "0x00000000000000000000000000000000000000bb", tickSpacing: 100, token0: { address: "0xt0" }, token1: { address: "0xt1" } },
    newPosition: { gauge: null },
    funds: [],
  } as never;
  const approvePosition = { to: chain.positionManager, value: "0", data: `0x095ea7b3${chain.metarouter.slice(2).padStart(64, "0")}${(42).toString(16).padStart(64, "0")}` as `0x${string}` };
  assert.equal(guardPlanTx(plan, "0xaa", approvePosition), true);
  assert.equal(guardPlanTx(plan, "0xaa", { ...approvePosition, to: "0x00000000000000000000000000000000000000ee" }), false);
  assert.equal(guardPlanTx(plan, "0xaa", { ...approvePosition, value: "1" }), false);
});

test("only the newest preview may land: an older response or one from before an edit is dropped", () => {
  const gate = createLatestGate();
  const first = gate.begin();
  const second = gate.begin();
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);
  gate.invalidate();
  assert.equal(gate.isCurrent(second), false, "an edit after the request makes its answer stale");
});

test("signing rebuilds from the reviewed request, not from what the form says now", () => {
  const reviewed = buildPlanRequest({
    chainId: 8453, walletAddress: "0xAA", tokenId: "42", range: { tickLower: 100, tickUpper: 300 },
    slippageBps: 50, maxImpactBps: 100, addFunds: false, funds: [],
  });
  assert.deepEqual(rebuildRequest(reviewed, { sqrtPriceX96: "123" }), { ...reviewed, expectedSqrtPriceX96: "123" });
  assert.equal(reviewed.expectedSqrtPriceX96, undefined, "the reviewed body is not mutated");
});
