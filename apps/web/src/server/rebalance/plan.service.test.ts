import assert from "node:assert/strict";
import test from "node:test";

import { decodeFunctionData, parseAbi, type Hex } from "viem";

import { getRebalanceChain } from "@/chains/rebalance";
import { getSqrtRatioAtTick } from "@/server/live/clMath";
import { decodeMetarouterExecute } from "@/server/protocols/aero/metarouterDecoder";

import { buildRebalancePlan, type PlanDeps, type PlanRequest } from "./plan.service";
import type { RebalanceState } from "./state";

const chain = getRebalanceChain(8453)!;
const WALLET = "0x00000000000000000000000000000000000000aa";
const POOL = "0x00000000000000000000000000000000000000bb";
const GAUGE = "0x00000000000000000000000000000000000000cc";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const NOW = new Date("2026-12-11T12:00:00Z");

const state = (overrides: Partial<RebalanceState> = {}): RebalanceState => ({
  status: "ok",
  chainId: 8453,
  block: 1000n,
  walletAddress: WALLET,
  position: { tokenId: 42n, staked: true, liquidity: 10n ** 12n, tickLower: -100, tickUpper: 100, tokensOwed0: 0n, tokensOwed1: 0n, positionApproved: false },
  pool: {
    address: POOL,
    token0: { address: USDC, symbol: "USDC", decimals: 6, walletBalance: 10n ** 9n, allowanceToRouter: 0n },
    token1: { address: CBBTC, symbol: "cbBTC", decimals: 6, walletBalance: 10n ** 9n, allowanceToRouter: 10n ** 9n },
    tickSpacing: 100,
    feePips: 500,
    sqrtPriceX96: getSqrtRatioAtTick(0),
    tick: 0,
    liquidity: 10n ** 18n,
  },
  gauge: { address: GAUGE, routerApproved: true, pendingEmissions: 5n, penalty: { active: false, blocksLeft: 0n } },
  ...overrides,
});

const request: PlanRequest = {
  chainId: 8453,
  walletAddress: WALLET,
  tokenId: 42n,
  // Entirely above the price: everything must become token0 (USDC).
  tickLower: 200,
  tickUpper: 400,
  slippageBps: 50,
  maxImpactBps: 100,
  funds: [],
};

function deps(overrides: Partial<PlanDeps> = {}): PlanDeps & { simulated: unknown[]; quoted: unknown[] } {
  const simulated: unknown[] = [];
  const quoted: unknown[] = [];
  return {
    simulated,
    quoted,
    readState: async () => state(),
    quote: async (input) => {
      quoted.push(input);
      return { ok: true, amountOut: (input.amountIn * 999n) / 1000n, sqrtPriceX96After: getSqrtRatioAtTick(1), initializedTicksCrossed: 0 };
    },
    simulate: async (tx) => {
      simulated.push(tx);
      return { status: "ok" };
    },
    now: () => NOW,
    ...overrides,
  };
}

test("a staked position with permissions in place gets a simulated single execute", async () => {
  const d = deps();
  const plan = await buildRebalancePlan(request, d);
  assert.equal(plan.status, "ready", JSON.stringify(plan, (_key, value) => (typeof value === "bigint" ? value.toString() : value)));
  if (plan.status !== "ready") return;
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.permissions, []);
  assert.deepEqual(plan.simulation, { status: "ok" });
  assert.equal(plan.execute.to, chain.metarouter);
  assert.equal(plan.execute.value, 0n);
  assert.deepEqual(d.simulated, [{ chainId: 8453, from: WALLET, to: chain.metarouter, data: plan.execute.data }]);
  assert.equal(plan.deadline, BigInt(Math.floor(NOW.getTime() / 1000) + 20 * 60));

  // Sell cbBTC (token1) for USDC, quoted from the Metaquoter, never an external price.
  assert.ok(plan.swap);
  assert.equal(plan.swap.tokenIn, CBBTC);
  assert.equal((d.quoted[0] as { metaquoter: string }).metaquoter, chain.metaquoter);
  assert.equal(plan.swap.minAmountOut, (plan.swap.quotedOut * 9950n) / 10000n);
  const decoded = decodeMetarouterExecute(plan.execute.data);
  assert.equal(decoded.status, "decoded");
  if (decoded.status !== "decoded") return;
  assert.deepEqual(decoded.operations.map((operation) => operation.name), [
    "UNSTAKE_GAUGE", "DECREASE_CL_LIQUIDITY", "COLLECT_CL_FEES", "BURN_CL_POSITION", "CL_SWAP_EXACT_IN", "MINT_CL_POSITION", "STAKE_GAUGE",
  ]);
  const mint = (decoded.operations[5].args as { params: { tickLower: number; tickUpper: number } }).params;
  assert.deepEqual([mint.tickLower, mint.tickUpper], [200, 400]);
  assert.equal(plan.exit.pendingEmissions, 5n);
  assert.equal(plan.newPosition.staked, true);
});

test("missing permissions are returned as guarded transactions and the simulation waits for them", async () => {
  const d = deps({
    readState: async () => state({
      gauge: { address: GAUGE, routerApproved: false, pendingEmissions: null, penalty: { active: false, blocksLeft: 0n } },
    }),
  });
  const plan = await buildRebalancePlan({ ...request, funds: [{ token: USDC, amount: 1000n }, { token: CBBTC, amount: 5n }] }, d);
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready") return;
  assert.deepEqual(plan.permissions.map((permission) => [permission.kind, permission.to]), [
    ["approve_gauge", GAUGE],
    ["approve_token", USDC],
  ]);
  const approve = decodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), data: plan.permissions[1].data as Hex });
  assert.deepEqual([approve.args[0].toLowerCase(), approve.args[1]], [chain.metarouter, 1000n], "exact amount, to the Metarouter");
  assert.deepEqual(plan.simulation, { status: "pending_permissions" });
  assert.equal(d.simulated.length, 0);
});

test("an unstaked position asks for the position approval and keeps the new one unstaked by default", async () => {
  const plan = await buildRebalancePlan(request, deps({
    readState: async () => state({ position: { ...state().position, staked: false } }),
  }));
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready") return;
  assert.deepEqual(plan.permissions.map((permission) => permission.kind), ["approve_position"]);
  assert.equal(plan.newPosition.staked, false);
});

test("an open penalty window, a large impact or a price move blocks signing", async () => {
  const penalty = await buildRebalancePlan(request, deps({
    readState: async () => state({ gauge: { address: GAUGE, routerApproved: true, pendingEmissions: null, penalty: { active: true, blocksLeft: 12n } } }),
  }));
  assert.equal(penalty.status, "ready");
  if (penalty.status === "ready") assert.deepEqual(penalty.blockers, ["PENALTY_ACTIVE"]);

  const impact = await buildRebalancePlan(request, deps({
    quote: async (input) => ({ ok: true, amountOut: input.amountIn / 2n, sqrtPriceX96After: getSqrtRatioAtTick(500), initializedTicksCrossed: 3 }),
  }));
  assert.equal(impact.status === "ready" && impact.blockers.includes("IMPACT_TOO_HIGH"), true);

  const moved = await buildRebalancePlan({ ...request, expectedSqrtPriceX96: getSqrtRatioAtTick(-60) }, deps());
  assert.equal(moved.status === "ready" && moved.blockers.includes("PRICE_MOVED"), true);
  const still = await buildRebalancePlan({ ...request, expectedSqrtPriceX96: getSqrtRatioAtTick(-4) }, deps());
  assert.equal(still.status === "ready" && still.blockers.includes("PRICE_MOVED"), false);
});

test("a failed simulation blocks and names the revert", async () => {
  const plan = await buildRebalancePlan(request, deps({ simulate: async () => ({ status: "failed", reason: "TooLittleReceived" }) }));
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready") return;
  assert.deepEqual(plan.simulation, { status: "failed", reason: "TooLittleReceived" });
  assert.deepEqual(plan.blockers, ["SIMULATION_FAILED"]);
});

test("invalid input is refused before any quote", async () => {
  const d = deps();
  assert.deepEqual(await buildRebalancePlan({ ...request, tickLower: 150 }, d), { status: "error", code: "INVALID_RANGE" });
  assert.deepEqual(await buildRebalancePlan({ ...request, chainId: 10 }, d), { status: "error", code: "UNSUPPORTED_CHAIN" });
  assert.deepEqual(await buildRebalancePlan({ ...request, funds: [{ token: "0x00000000000000000000000000000000000000ee", amount: 1n }] }, d), { status: "error", code: "FUND_TOKEN_NOT_IN_POOL" });
  assert.deepEqual(await buildRebalancePlan({ ...request, funds: [{ token: USDC, amount: 10n ** 10n }] }, d), { status: "error", code: "INSUFFICIENT_BALANCE" });
  assert.deepEqual(await buildRebalancePlan(request, deps({ readState: async () => state({ position: { ...state().position, liquidity: 0n } }) })), { status: "error", code: "EMPTY_POSITION" });
  assert.deepEqual(await buildRebalancePlan(request, deps({ readState: async () => ({ status: "error", code: "NOT_OWNER" }) })), { status: "error", code: "NOT_OWNER" });
  assert.deepEqual(await buildRebalancePlan(request, deps({ quote: async () => ({ ok: false, reason: "x" }) })), { status: "error", code: "QUOTE_FAILED" });
  assert.equal(d.quoted.length, 0);
});

test("the swap is sized without the position's own liquidity, which leaves the pool before the swap", async () => {
  // The only active liquidity is the position itself: once removed, nothing is left to swap against.
  const plan = await buildRebalancePlan(request, deps({
    readState: async () => state({ pool: { ...state().pool, liquidity: 10n ** 12n } }),
  }));
  assert.deepEqual(plan, { status: "error", code: "NO_ACTIVE_LIQUIDITY" });
});

test("the impact limit uses the worse of the quote and the model without the position's own liquidity", async () => {
  // The position holds half of the active liquidity: the quote (taken with it still in the pool) understates the move.
  const thin = state({
    position: { ...state().position, liquidity: 5n * 10n ** 11n, tickLower: -1000, tickUpper: 1000 },
    pool: { ...state().pool, liquidity: 10n ** 12n },
  });
  const plan = await buildRebalancePlan({ ...request, maxImpactBps: 1000 }, deps({
    readState: async () => thin,
    // A quote reporting almost no move.
    quote: async (input) => ({ ok: true, amountOut: (input.amountIn * 999n) / 1000n, sqrtPriceX96After: getSqrtRatioAtTick(-1), initializedTicksCrossed: 0 }),
  }));
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready" || !plan.swap) return;
  assert.ok(plan.swap.impactBps > 2, `impact ${plan.swap.impactBps} must come from the model, not the 1-tick quote`);
  const strict = await buildRebalancePlan({ ...request, maxImpactBps: Math.floor(plan.swap.impactBps) - 1 }, deps({
    readState: async () => thin,
    quote: async (input) => ({ ok: true, amountOut: (input.amountIn * 999n) / 1000n, sqrtPriceX96After: getSqrtRatioAtTick(-1), initializedTicksCrossed: 0 }),
  }));
  assert.equal(strict.status === "ready" && strict.blockers.includes("IMPACT_TOO_HIGH"), true);
});

test("the same token twice in the funds is refused", async () => {
  assert.deepEqual(
    await buildRebalancePlan({ ...request, funds: [{ token: USDC, amount: 6n * 10n ** 8n }, { token: USDC, amount: 6n * 10n ** 8n }] }, deps()),
    { status: "error", code: "DUPLICATE_FUND_TOKEN" },
  );
});
