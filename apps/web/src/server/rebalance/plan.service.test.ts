import assert from "node:assert/strict";
import test from "node:test";

import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, pad, parseAbi, type Hex } from "viem";

import { getRebalanceChain } from "@/chains/rebalance";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "@/server/live/clMath";
import { decodeMetarouterExecute } from "@/server/protocols/aero/metarouterDecoder";

import { metaquoterAbi } from "./abis";
import type { SimCall, SimLog, SimResult } from "./chainCalls";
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
  gauge: { address: GAUGE, routerApproved: true, claimApproved: false, pendingEmissions: 5n, penalty: { active: false, blocksLeft: 0n } },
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

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const transfer = (token: string, from: string, to: string, amount: bigint): SimLog => ({
  address: token,
  topics: [TRANSFER, pad(from as Hex), pad(to as Hex)],
  data: encodeAbiParameters([{ type: "uint256" }], [amount]),
});

type Quote = (amountIn: bigint) => SimResult;
const quoteOf = (amountOut: (amountIn: bigint) => bigint, tickAfter: number, crossed = 0): Quote => (amountIn) => ({
  ok: true,
  data: encodeFunctionResult({ abi: metaquoterAbi, functionName: "quoteExactInputSingleV3", result: [amountOut(amountIn), getSqrtRatioAtTick(tickAfter), crossed] }),
  logs: [],
});

/**
 * Fake `eth_simulateV1`: the last call says which run it is. The exit pays the router the position's principal at
 * the pool price plus `fees`, and the wallet `walletFees`; the quote answers with `quote`; the batch with `final`.
 */
function fakeSimulate(options: { fees?: [bigint, bigint]; walletFees?: [bigint, bigint]; exit?: SimResult | null; quote?: Quote; final?: SimResult } = {}) {
  const runs: Array<{ block: bigint; calls: SimCall[] }> = [];
  const simulate: PlanDeps["simulate"] = async ({ block, calls }) => {
    runs.push({ block, calls });
    const last = calls.at(-1)!;
    const prefix: SimResult[] = calls.slice(0, -1).map(() => ({ ok: true, data: "0x", logs: [] }));
    const exitResult = (s: RebalanceState): SimResult => {
      const principal = getAmountsForLiquidity({ sqrtRatioX96: s.pool.sqrtPriceX96, tickLower: s.position.tickLower, tickUpper: s.position.tickUpper, liquidity: s.position.liquidity });
      const [fee0, fee1] = options.fees ?? [0n, 0n];
      const [w0, w1] = options.walletFees ?? [0n, 0n];
      return {
        ok: true,
        data: "0x",
        logs: [
          transfer(USDC, POOL, chain.metarouter, principal.amount0 + fee0),
          transfer(CBBTC, POOL, chain.metarouter, principal.amount1 + fee1),
          ...(w0 ? [transfer(USDC, POOL, WALLET, w0)] : []),
          ...(w1 ? [transfer(CBBTC, POOL, WALLET, w1)] : []),
          transfer(USDC, chain.metarouter, WALLET, 1n),
        ],
      };
    };
    if (last.to === chain.metaquoter) {
      const exit = options.exit === undefined ? exitResult(currentState) : options.exit;
      const decoded = decodeFunctionData({ abi: metaquoterAbi, data: last.data });
      return exit === null ? null : [...prefix.slice(0, -1), exit, (options.quote ?? quoteOf((amountIn) => (amountIn * 999n) / 1000n, 1))(decoded.args[2] as bigint)];
    }
    const ops = decodeMetarouterExecute(last.data);
    const isBatch = ops.status === "decoded" && ops.operations.some((operation) => operation.name === "MINT_CL_POSITION");
    if (isBatch) return [...prefix, options.final ?? { ok: true, data: "0x", logs: [] }];
    const exit = options.exit === undefined ? exitResult(currentState) : options.exit;
    return exit === null ? null : [...prefix, exit];
  };
  return { simulate, runs };
}

let currentState = state();

function deps(overrides: Partial<PlanDeps> & { sim?: Parameters<typeof fakeSimulate>[0]; with?: RebalanceState } = {}) {
  currentState = overrides.with ?? state();
  const fake = fakeSimulate(overrides.sim);
  return {
    runs: fake.runs,
    readState: async () => currentState,
    simulate: fake.simulate,
    now: () => NOW,
    ...overrides,
  } satisfies PlanDeps & { runs: unknown[] };
}

test("a staked position with permissions in place gets a single execute simulated on the plan's block", async () => {
  const d = deps();
  const plan = await buildRebalancePlan(request, d);
  assert.equal(plan.status, "ready", JSON.stringify(plan, (_key, value) => (typeof value === "bigint" ? value.toString() : value)));
  if (plan.status !== "ready") return;
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.permissions, []);
  assert.deepEqual(plan.simulation, { status: "ok" });
  assert.equal(plan.execute.to, chain.metarouter);
  assert.equal(plan.execute.value, 0n);
  assert.deepEqual(d.runs.map((run) => run.block), [1000n, 1000n, 1000n], "exit, quote and batch all on the snapshot block");
  assert.deepEqual(d.runs[2].calls, [{ from: WALLET, to: chain.metarouter, data: plan.execute.data }]);
  assert.equal(d.runs[1].calls.at(-1)?.to, chain.metaquoter);
  assert.equal(d.runs[1].calls.at(-1)?.from, undefined, "the quote carries no wallet address");
  assert.equal(plan.deadline, BigInt(Math.floor(NOW.getTime() / 1000) + 20 * 60));

  // Sell cbBTC (token1) for USDC, quoted from the Metaquoter after the exit, never an external price.
  assert.ok(plan.swap);
  assert.equal(plan.swap.tokenIn, CBBTC);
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
  assert.equal(plan.exit.owedToWallet, true);
  assert.equal(plan.exit.emissionsTo, "wallet");
  assert.equal(plan.newPosition.staked, true);
});

test("the router balance comes from the simulated exit, pending fees included, and sizes the swap", async () => {
  const plain = await buildRebalancePlan(request, deps());
  const withFees = await buildRebalancePlan(request, deps({ sim: { fees: [0n, 10n ** 9n], walletFees: [3n, 4n] } }));
  assert.equal(plain.status === "ready" && withFees.status === "ready", true);
  if (plain.status !== "ready" || withFees.status !== "ready" || !plain.swap || !withFees.swap) return;
  assert.equal(withFees.exit.amount1 - plain.exit.amount1, 10n ** 9n, "fees collected into the router are part of the batch");
  assert.ok(withFees.swap.amountIn > plain.swap.amountIn, "and the swap is sized on them");
  assert.deepEqual([withFees.exit.owed0, withFees.exit.owed1], [3n, 4n], "fees the gauge pays the wallet, not counting the router's sweep");
});

test("an exit that cannot be simulated stops the plan instead of guessing the fees", async () => {
  assert.deepEqual(await buildRebalancePlan(request, deps({ sim: { exit: null } })), { status: "error", code: "EXIT_SIMULATION_FAILED" });
  assert.deepEqual(await buildRebalancePlan(request, deps({ sim: { exit: { ok: false, reason: "NotPositionOwner" } } })), { status: "error", code: "EXIT_SIMULATION_FAILED" });
});

test("with approvedForClaim the gauge pays the router, so nothing is owed to the wallet", async () => {
  const plan = await buildRebalancePlan(request, deps({ with: state({ gauge: { ...state().gauge!, claimApproved: true } }) }));
  assert.equal(plan.status === "ready" && plan.exit.owedToWallet, false);
  assert.equal(plan.status === "ready" && plan.exit.emissionsTo, "router", "the AERO goes to the router too");
});

test("missing permissions are returned as guarded transactions and run first in every simulation", async () => {
  const d = deps({
    with: state({ gauge: { ...state().gauge!, routerApproved: false, pendingEmissions: null } }),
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
  for (const run of d.runs) {
    assert.deepEqual(run.calls.slice(0, 2), plan.permissions.map((permission) => ({ from: WALLET, to: permission.to, data: permission.data })));
  }
  assert.deepEqual(plan.simulation, { status: "ok" });
});

test("an unstaked position asks for the position approval and keeps the new one unstaked by default", async () => {
  const plan = await buildRebalancePlan(request, deps({ with: state({ position: { ...state().position, staked: false } }) }));
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready") return;
  assert.deepEqual(plan.permissions.map((permission) => permission.kind), ["approve_position"]);
  assert.equal(plan.newPosition.staked, false);
  assert.equal(plan.exit.owedToWallet, false);
});

test("an open penalty window, a large impact or a price move blocks signing", async () => {
  const penalty = await buildRebalancePlan(request, deps({ with: state({ gauge: { ...state().gauge!, penalty: { active: true, blocksLeft: 12n } } }) }));
  assert.equal(penalty.status, "ready");
  if (penalty.status === "ready") assert.deepEqual(penalty.blockers, ["PENALTY_ACTIVE"]);

  const impact = await buildRebalancePlan(request, deps({ sim: { quote: quoteOf((amountIn) => amountIn / 2n, 500, 3) } }));
  assert.equal(impact.status === "ready" && impact.blockers.includes("IMPACT_TOO_HIGH"), true);

  const moved = await buildRebalancePlan({ ...request, expectedSqrtPriceX96: getSqrtRatioAtTick(-60) }, deps());
  assert.equal(moved.status === "ready" && moved.blockers.includes("PRICE_MOVED"), true);
  const still = await buildRebalancePlan({ ...request, expectedSqrtPriceX96: getSqrtRatioAtTick(-4) }, deps());
  assert.equal(still.status === "ready" && still.blockers.includes("PRICE_MOVED"), false);
});

test("the impact comes from the quote taken after the exit, which walks the pool without the position", async () => {
  // Whatever the pool held before, the post-exit quote's price after the swap is the impact.
  const plan = await buildRebalancePlan({ ...request, maxImpactBps: 1000 }, deps({ sim: { quote: quoteOf((amountIn) => amountIn, 300, 2) } }));
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready" || !plan.swap) return;
  assert.ok(Math.abs(plan.swap.impactBps - (1.0001 ** 300 - 1) * 10_000) < 0.01, String(plan.swap.impactBps));
  assert.equal(plan.swap.ticksCrossed, 2);
});

test("a failed simulation blocks and names the revert", async () => {
  const plan = await buildRebalancePlan(request, deps({ sim: { final: { ok: false, reason: "TooLittleReceived" } } }));
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready") return;
  assert.deepEqual(plan.simulation, { status: "failed", reason: "TooLittleReceived" });
  assert.deepEqual(plan.blockers, ["SIMULATION_FAILED"]);
});

test("invalid input is refused before anything is simulated", async () => {
  const d = deps();
  assert.deepEqual(await buildRebalancePlan({ ...request, tickLower: 150 }, d), { status: "error", code: "INVALID_RANGE" });
  assert.deepEqual(await buildRebalancePlan({ ...request, chainId: 10 }, d), { status: "error", code: "UNSUPPORTED_CHAIN" });
  assert.deepEqual(await buildRebalancePlan({ ...request, funds: [{ token: "0x00000000000000000000000000000000000000ee", amount: 1n }] }, d), { status: "error", code: "FUND_TOKEN_NOT_IN_POOL" });
  assert.deepEqual(await buildRebalancePlan({ ...request, funds: [{ token: USDC, amount: 10n ** 10n }] }, d), { status: "error", code: "INSUFFICIENT_BALANCE" });
  assert.deepEqual(await buildRebalancePlan({ ...request, funds: [{ token: USDC, amount: 6n * 10n ** 8n }, { token: USDC, amount: 6n * 10n ** 8n }] }, d), { status: "error", code: "DUPLICATE_FUND_TOKEN" });
  assert.equal(d.runs.length, 0);
  assert.deepEqual(await buildRebalancePlan(request, deps({ with: state({ position: { ...state().position, liquidity: 0n } }) })), { status: "error", code: "EMPTY_POSITION" });
  assert.deepEqual(await buildRebalancePlan(request, deps({ readState: async () => ({ status: "error", code: "NOT_OWNER" }) })), { status: "error", code: "NOT_OWNER" });
  assert.deepEqual(await buildRebalancePlan(request, deps({ sim: { quote: () => ({ ok: false, reason: "x" }) } })), { status: "error", code: "QUOTE_FAILED" });
});

test("the swap is sized without the position's own liquidity, which leaves the pool before the swap", async () => {
  // The only active liquidity is the position itself: once removed, nothing is left to swap against.
  const plan = await buildRebalancePlan(request, deps({ with: state({ pool: { ...state().pool, liquidity: 10n ** 12n } }) }));
  assert.deepEqual(plan, { status: "error", code: "NO_ACTIVE_LIQUIDITY" });
});

test("a range and slippage whose minimums round to zero are blocked for lack of price protection", async () => {
  // The position spans [-100, 100] at tick 0: a 5 % band leaves the range on both sides, so both removal minimums are zero.
  const plan = await buildRebalancePlan({ ...request, slippageBps: 500 }, deps());
  assert.equal(plan.status === "ready" && plan.blockers.includes("NO_PRICE_PROTECTION"), true);
  const fine = await buildRebalancePlan(request, deps());
  assert.equal(fine.status === "ready" && fine.blockers.includes("NO_PRICE_PROTECTION"), false);
});

test("the quote, the preview and the mint use the amount the encoded share will really spend", async () => {
  const d = deps();
  // A range that needs part of a token, so the share is below 100 % and rounds.
  const plan = await buildRebalancePlan({ ...request, tickLower: -100, tickUpper: 900 }, d);
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready" || !plan.swap) return assert.fail("expected a swap");
  assert.ok(plan.swap.tokenIn === CBBTC);
  const quoteCall = d.runs[1].calls.at(-1)!;
  const quoted = decodeFunctionData({ abi: metaquoterAbi, data: quoteCall.data }).args[2] as bigint;
  const balance1 = plan.exit.amount1;
  const decoded = decodeMetarouterExecute(plan.execute.data);
  if (decoded.status !== "decoded") return assert.fail("not decoded");
  const swapOp = decoded.operations.find((operation) => operation.name === "CL_SWAP_EXACT_IN")!;
  const pips = ((swapOp.args as { params: { amountIn: { value: bigint } } }).params.amountIn.value);
  const executable = (balance1 * pips) / 1_000_000n;
  assert.equal(quoted, executable, "quoted amount = what the router spends");
  assert.equal(plan.swap.amountIn, executable, "preview amount = what the router spends");
});

test("a batch whose amounts ignore the price (no swap, one token in and out) is blocked too", async () => {
  // Copilot's case: from [1000, 2000] to [2000, 3000] at tick 0, all token0, no swap, minimums positive.
  const plan = await buildRebalancePlan({ ...request, tickLower: 2000, tickUpper: 3000 }, deps({
    with: state({ position: { ...state().position, tickLower: 1000, tickUpper: 2000 } }),
  }));
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready") return;
  assert.equal(plan.swap, null);
  assert.ok(plan.blockers.includes("NO_PRICE_PROTECTION"), JSON.stringify(plan.blockers));
});
