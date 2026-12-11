import assert from "node:assert/strict";
import test from "node:test";

import enRebalance from "@/i18n/locales/en/rebalance.json";

import {
  assertSender,
  awaitSubmitted,
  createLatestGate,
  phaseAfterInvalidate,
  rebuildRequest,
  REBALANCE_ERROR_CODES,
  buildPlanRequest,
  explorerTxUrl,
  parseFundAmount,
  rebalanceErrorKey,
  tokenAmount,
} from "./rebalance.mappers";

const WALLET = "0x00000000000000000000000000000000000000aa";
const GAUGE = "0x74a30b3357121a822adb91a539f4b11b5fb7cb3f";
const POOL = "0x00000000000000000000000000000000000000bb";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";

/** The parts of a server plan the browser guard reads. */
const browserPlan = (overrides: { funds: Array<{ token: string; amount: string }>; tokenId?: string }) => ({
  chainId: 8453,
  tokenId: overrides.tokenId ?? "42",
  pool: { address: POOL, tickSpacing: 100, token0: { address: USDC }, token1: { address: CBBTC } },
  newPosition: { gauge: GAUGE, amount0Min: "8", amount1Min: "9", staked: true },
  exit: { amount0Min: "1", amount1Min: "2" },
  swap: { tokenIn: USDC, sharePips: "400000", minAmountOut: "7" },
  funds: overrides.funds,
}) as never;

/** The state the panel loaded on its own for the position it was opened for. */
const opened = (overrides: { pool?: string; gauge?: string | null; tokenId?: string } = {}) => ({
  chainId: 8453,
  position: { tokenId: overrides.tokenId ?? "42", staked: true },
  pool: { address: overrides.pool ?? POOL, tickSpacing: 100, token0: { address: USDC }, token1: { address: CBBTC } },
  gauge: overrides.gauge === undefined ? { address: GAUGE } : overrides.gauge === null ? null : { address: overrides.gauge },
}) as never;

const reviewedBody = (overrides: { funds: Array<{ token: string; amount: string }> }) => ({
  chainId: 8453, walletAddress: WALLET, tokenId: "42", tickLower: -62200, tickUpper: -61300, slippageBps: 50, maxImpactBps: 100, funds: overrides.funds,
});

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
  const plan = browserPlan({ funds: [] });
  const body = reviewedBody({ funds: [] });
  const approvePosition = { to: chain.positionManager, value: "0", data: `0x095ea7b3${chain.metarouter.slice(2).padStart(64, "0")}${(42).toString(16).padStart(64, "0")}` as `0x${string}` };
  assert.equal(guardPlanTx(plan, body, opened(), approvePosition), true);
  assert.equal(guardPlanTx(plan, body, opened(), { ...approvePosition, to: "0x00000000000000000000000000000000000000ee" }), false);
  assert.equal(guardPlanTx(plan, body, opened(), { ...approvePosition, value: "1" }), false);
});

test("the browser guard binds funds, position, chain and range to the reviewed request, not to the server answer", async () => {
  const { guardPlanTx } = await import("./rebalance.mappers");
  const { getRebalanceChain } = await import("@/chains/rebalance");
  const { buildRebalanceOps, encodeRebalanceExecute } = await import("@/rebalance/commands");
  const chain = getRebalanceChain(8453)!;
  const tx = (amount: bigint, tickLower = -62200) => ({
    to: chain.metarouter,
    value: "0",
    data: encodeRebalanceExecute(buildRebalanceOps({
      metarouter: chain.metarouter, clFactory: chain.clFactory, wallet: WALLET,
      position: { tokenId: 42n, liquidity: 1000n, gauge: GAUGE, staked: true },
      exitMinimums: { amount0Min: 1n, amount1Min: 2n },
      funds: [{ token: USDC, amount }],
      swap: { pool: POOL, tokenIn: USDC, sharePips: 400_000n, minAmountOut: 7n },
      mint: { token0: USDC, token1: CBBTC, tickSpacing: 100, tickLower, tickUpper: -61300, amount0Min: 8n, amount1Min: 9n },
      stakeNewPosition: true, deadline: 1_800_000_000n,
    }), 1_800_000_000n),
  });
  const body = reviewedBody({ funds: [{ token: USDC, amount: "5" }] });
  assert.equal(guardPlanTx(browserPlan({ funds: [{ token: USDC, amount: "5" }] }), body, opened(), tx(5n)), true);
  // The server answer claims 999 and its calldata pulls 999: the reviewed request said 5.
  assert.equal(guardPlanTx(browserPlan({ funds: [{ token: USDC, amount: "999" }] }), body, opened(), tx(999n)), false);
  assert.equal(guardPlanTx(browserPlan({ funds: [{ token: USDC, amount: "5" }] }), body, opened(), tx(5n, -62300)), false, "mint ticks must be the reviewed range");
  assert.equal(guardPlanTx(browserPlan({ funds: [], tokenId: "43" }), body, opened(), tx(5n)), false, "another position");
  assert.equal(guardPlanTx(browserPlan({ funds: [] }), { ...body, chainId: 10 }, opened(), tx(5n)), false, "another chain");
});

test("pool, gauge and position also come from the state the panel loaded for the opened position", async () => {
  const { guardPlanTx } = await import("./rebalance.mappers");
  const { getRebalanceChain } = await import("@/chains/rebalance");
  const chain = getRebalanceChain(8453)!;
  const plan = browserPlan({ funds: [], tokenId: "43" });
  const body = { ...reviewedBody({ funds: [] }), tokenId: "43" };
  // The answer and the request both say 43, but the panel was opened for 42.
  const approve43 = { to: chain.positionManager, value: "0", data: `0x095ea7b3${chain.metarouter.slice(2).padStart(64, "0")}${(43).toString(16).padStart(64, "0")}` as `0x${string}` };
  assert.equal(guardPlanTx(plan, body, opened(), approve43), false);
  const approve42 = { ...approve43, data: `0x095ea7b3${chain.metarouter.slice(2).padStart(64, "0")}${(42).toString(16).padStart(64, "0")}` as `0x${string}` };
  assert.equal(guardPlanTx(browserPlan({ funds: [] }), reviewedBody({ funds: [] }), opened(), approve42), true);
  assert.equal(guardPlanTx(browserPlan({ funds: [] }), reviewedBody({ funds: [] }), opened({ pool: "0x00000000000000000000000000000000000000cc" }), approve42), false, "another pool");
  const approveGauge = { to: GAUGE, value: "0", data: `0xa22cb465${chain.metarouter.slice(2).padStart(64, "0")}${"1".padStart(64, "0")}` as `0x${string}` };
  assert.equal(guardPlanTx(browserPlan({ funds: [] }), reviewedBody({ funds: [] }), opened(), approveGauge), true);
  assert.equal(guardPlanTx(browserPlan({ funds: [] }), reviewedBody({ funds: [] }), opened({ gauge: "0x00000000000000000000000000000000000000dd" }), approveGauge), false, "another gauge");
});

test("editing during a preview frees the preview button but never interrupts signing", () => {
  assert.equal(phaseAfterInvalidate("previewing"), "idle");
  for (const phase of ["permission", "rebuilding", "execute", "waiting", "done", "idle"] as const) assert.equal(phaseAfterInvalidate(phase), phase);
});

test("a submitted transaction keeps its hash when its confirmation cannot be read", async () => {
  assert.deepEqual(await awaitSubmitted("0xh", async () => "success"), { status: "confirmed", hash: "0xh" });
  assert.deepEqual(await awaitSubmitted("0xh", async () => "reverted"), { status: "reverted", hash: "0xh" });
  assert.deepEqual(await awaitSubmitted("0xh", async () => { throw new Error("timeout"); }), { status: "unknown", hash: "0xh" });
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

test("every transaction is sent from the position's wallet; another connected account aborts it", () => {
  assert.equal(assertSender("0xAA", "0xaa"), "0xaa");
  assert.throws(() => assertSender("0xbb", "0xaa"), /WRONG_WALLET/);
  assert.throws(() => assertSender(undefined, "0xaa"), /WRONG_WALLET/);
});
