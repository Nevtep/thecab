/**
 * Rebalance plan (fase 8, F8-T4): reads the live state at one block, simulates the exit on that block to learn what
 * the router will hold (pending fees included), sizes the swap and quotes it with the Metaquoter on the state left
 * after the exit, builds the Metarouter batch, proves it decodes back to itself, guards it, lists the missing
 * permissions and simulates permissions plus batch from the wallet on the same block. It only reads: signing and
 * sending are the user's, in their own wallet.
 */
import { encodeFunctionData, type Hex } from "viem";

import { getRebalanceChain, type RebalanceChain } from "@/chains/rebalance";
import { getAmountsForLiquidity, isInRange } from "@/server/live/clMath";
import { batchPriceBound, depositedAmounts, executableShare, lacksPriceProtection, minimumOut, mintMinimums, removalMinimums } from "@/rebalance/amounts";
import { buildExitOps, buildRebalanceOps, encodeRebalanceExecute, verifyRebalanceRoundTrip } from "@/rebalance/commands";
import { guardRebalanceTx, type GuardContext, type SignableTx } from "@/rebalance/guard";
import { sizeRebalanceSwap } from "@/rebalance/swapSizing";
import { isValidRange } from "@/rebalance/tickMath";

import { rebalanceErc20Abi, rebalanceGaugeAbi, rebalanceNpmAbi } from "./abis";
import { decodeQuote, encodeQuote, transfersTo, type SimCall, type SimulateCalls } from "./chainCalls";
import type { RebalanceState, RebalanceStateError } from "./state";

/** A signed batch must land within this time; past it the Metarouter reverts `Expired`. */
const DEADLINE_SECONDS = 20 * 60;

export type PlanRequest = {
  chainId: number;
  walletAddress: string;
  tokenId: bigint;
  tickLower: number;
  tickUpper: number;
  slippageBps: number;
  maxImpactBps: number;
  /** Free wallet balances to add; only the pool's own tokens. */
  funds: Array<{ token: string; amount: bigint }>;
  /** Defaults to the current staking state of the position. */
  stakeNewPosition?: boolean;
  /** Pool price of the plan the user reviewed; a move beyond the slippage blocks signing. */
  expectedSqrtPriceX96?: bigint;
};

export type PlanDeps = {
  readState: (input: { chainId: number; walletAddress: string; tokenId: bigint }) => Promise<RebalanceState | RebalanceStateError>;
  /** `eth_simulateV1` on the state of a block; null when the request fails. */
  simulate: SimulateCalls;
  now: () => Date;
};

export type PlanBlocker = "PENALTY_ACTIVE" | "IMPACT_TOO_HIGH" | "PRICE_MOVED" | "NO_PRICE_PROTECTION" | "SIMULATION_FAILED";
export type PlanPermission = SignableTx & { kind: "approve_token" | "approve_position" | "approve_gauge"; token?: string; amount?: bigint };

export type RebalancePlan = {
  status: "ready";
  chainId: number;
  tokenId: bigint;
  block: bigint;
  deadline: bigint;
  sqrtPriceX96: bigint;
  tick: number;
  pool: RebalanceState["pool"];
  currentRange: { tickLower: number; tickUpper: number };
  newRange: { tickLower: number; tickUpper: number };
  slippageBps: number;
  exit: {
    /** What the exit leaves in the router: principal plus the fees collected into the batch, from the simulation. */
    amount0: bigint;
    amount1: bigint;
    /** Fees the gauge pays straight to the wallet on withdrawal (staked, without `approvedForClaim`), simulated. */
    owed0: bigint;
    owed1: bigint;
    owedToWallet: boolean;
    /** Slippage minimums of the liquidity removal, as encoded in the batch. */
    amount0Min: bigint;
    amount1Min: bigint;
    pendingEmissions: bigint | null;
    /**
     * Where the gauge pays the pending AERO: the wallet, or the router when `approvedForClaim(wallet, router)`. AERO
     * reaching the router is not measured by the exit simulation, which only follows the pool's two tokens.
     */
    emissionsTo: "wallet" | "router" | null;
    staked: boolean;
    penalty: { active: boolean; blocksLeft: bigint };
  };
  funds: Array<{ token: string; amount: bigint }>;
  /** `sharePips` is the share of the router balance the swap is encoded with; `amountIn` is what it spends. */
  swap: { tokenIn: string; tokenOut: string; sharePips: bigint; amountIn: bigint; quotedOut: bigint; minAmountOut: bigint; impactBps: number; ticksCrossed: number } | null;
  newPosition: { amount0: bigint; amount1: bigint; amount0Min: bigint; amount1Min: bigint; liquidity: bigint; staked: boolean; gauge: string | null };
  /** What the router returns to the wallet at the end, estimated at the quoted price. */
  leftovers: { amount0: bigint; amount1: bigint };
  permissions: PlanPermission[];
  execute: SignableTx;
  /** Permissions plus batch, from the wallet, on the plan's block. */
  simulation: { status: "ok" } | { status: "failed"; reason: string };
  blockers: PlanBlocker[];
};

export type PlanError = {
  status: "error";
  code:
    | RebalanceStateError["code"]
    | "INVALID_RANGE"
    | "EMPTY_POSITION"
    | "FUND_TOKEN_NOT_IN_POOL"
    | "INSUFFICIENT_BALANCE"
    | "DUPLICATE_FUND_TOKEN"
    | "NO_ACTIVE_LIQUIDITY"
    | "EXIT_SIMULATION_FAILED"
    | "QUOTE_FAILED"
    | "ROUND_TRIP_FAILED"
    | "GUARD_REFUSED";
};

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const fail = (code: PlanError["code"]): PlanError => ({ status: "error", code });

/** Relative move of the price between two square-root prices, in basis points. */
function priceMoveBps(from: bigint, to: bigint) {
  if (from === 0n) return Number.POSITIVE_INFINITY;
  const ratio = Number((to * to * 10n ** 18n) / (from * from)) / 1e18;
  return Math.abs(ratio - 1) * 10_000;
}

function permissionsFor(state: RebalanceState, chain: RebalanceChain, funds: PlanRequest["funds"]): PlanPermission[] {
  const router = chain.metarouter as Hex;
  const permissions: PlanPermission[] = [];
  if (state.position.staked && state.gauge && !state.gauge.routerApproved) {
    permissions.push({
      kind: "approve_gauge",
      to: state.gauge.address,
      data: encodeFunctionData({ abi: rebalanceGaugeAbi, functionName: "setApprovalForAll", args: [router, true] }),
      value: 0n,
    });
  }
  if (!state.position.staked && !state.position.positionApproved) {
    permissions.push({
      kind: "approve_position",
      to: chain.positionManager,
      data: encodeFunctionData({ abi: rebalanceNpmAbi, functionName: "approve", args: [router, state.position.tokenId] }),
      value: 0n,
    });
  }
  for (const fund of funds) {
    const token = same(fund.token, state.pool.token0.address) ? state.pool.token0 : state.pool.token1;
    if (fund.amount > 0n && token.allowanceToRouter < fund.amount) {
      // The exact amount, never an unlimited allowance.
      permissions.push({
        kind: "approve_token",
        to: token.address,
        data: encodeFunctionData({ abi: rebalanceErc20Abi, functionName: "approve", args: [router, fund.amount] }),
        value: 0n,
        token: token.address,
        amount: fund.amount,
      });
    }
  }
  return permissions;
}

export async function buildRebalancePlan(request: PlanRequest, deps: PlanDeps): Promise<RebalancePlan | PlanError> {
  const chain = getRebalanceChain(request.chainId);
  if (!chain) return fail("UNSUPPORTED_CHAIN");
  const state = await deps.readState({ chainId: request.chainId, walletAddress: request.walletAddress, tokenId: request.tokenId });
  if (state.status !== "ok") return fail(state.code);

  const { pool, position } = state;
  const newRange = { tickLower: request.tickLower, tickUpper: request.tickUpper };
  if (!isValidRange(newRange, pool.tickSpacing)) return fail("INVALID_RANGE");
  if (position.liquidity === 0n) return fail("EMPTY_POSITION");

  const funds = request.funds.filter((fund) => fund.amount > 0n);
  if (new Set(funds.map((fund) => fund.token.toLowerCase())).size !== funds.length) return fail("DUPLICATE_FUND_TOKEN");
  for (const fund of funds) {
    const token = [pool.token0, pool.token1].find((entry) => same(entry.address, fund.token));
    if (!token) return fail("FUND_TOKEN_NOT_IN_POOL");
    if (fund.amount > token.walletBalance) return fail("INSUFFICIENT_BALANCE");
  }
  const fundOf = (token: string) => funds.filter((fund) => same(fund.token, token)).reduce((sum, fund) => sum + fund.amount, 0n);

  const router = chain.metarouter;
  const wallet = state.walletAddress;
  const deadline = BigInt(Math.floor(deps.now().getTime() / 1000) + DEADLINE_SECONDS);
  const currentRange = { tickLower: position.tickLower, tickUpper: position.tickUpper };
  const exitMinimums = removalMinimums(pool.sqrtPriceX96, currentRange, position.liquidity, request.slippageBps);
  const positionInput = { tokenId: position.tokenId, liquidity: position.liquidity, gauge: state.gauge?.address ?? null, staked: position.staked };
  const permissions = permissionsFor(state, chain, funds);
  // Every simulation runs the missing permissions first, from the wallet, on the plan's block.
  const prefix: SimCall[] = permissions.map((permission) => ({ from: wallet, to: permission.to, data: permission.data }));
  const exitCall: SimCall = {
    from: wallet,
    to: router,
    data: encodeRebalanceExecute(buildExitOps({ metarouter: router, clFactory: chain.clFactory, position: positionInput, exitMinimums, deadline }), deadline),
  };

  // 1. The exit alone: what the router holds before the swap (principal plus every fee collected into it) and what
  //    the gauge pays straight to the wallet. Nothing is estimated from stored `tokensOwed`.
  const exitRun = await deps.simulate({ chainId: chain.chainId, block: state.block, calls: [...prefix, exitCall] });
  const exitResult = exitRun?.at(-1);
  if (!exitRun || !exitRun.every((result) => result.ok) || !exitResult?.ok) return fail("EXIT_SIMULATION_FAILED");
  const received0 = transfersTo(exitResult.logs, pool.token0.address, router);
  const received1 = transfersTo(exitResult.logs, pool.token1.address, router);
  const toWallet0 = transfersTo(exitResult.logs, pool.token0.address, wallet, router);
  const toWallet1 = transfersTo(exitResult.logs, pool.token1.address, wallet, router);
  const balance0 = received0 + fundOf(pool.token0.address);
  const balance1 = received1 + fundOf(pool.token1.address);

  // 2. Swap size on the pool without the position's own liquidity, which leaves before the swap.
  const ownActive = isInRange(pool.tick, position.tickLower, position.tickUpper) ? position.liquidity : 0n;
  const activeLiquidity = pool.liquidity > ownActive ? pool.liquidity - ownActive : 0n;
  let sized: ReturnType<typeof sizeRebalanceSwap>;
  try {
    sized = sizeRebalanceSwap({ sqrtPriceX96: pool.sqrtPriceX96, liquidity: activeLiquidity, feePips: pool.feePips, range: newRange, amount0: balance0, amount1: balance1 });
  } catch {
    return fail("NO_ACTIVE_LIQUIDITY");
  }

  // 3. The Metaquoter on the state after the exit: its output sets `minOut` and its price after the swap, walking the
  //    real tick curve, sets the impact and the mint minimums.
  let swap: RebalancePlan["swap"] = null;
  let share = { sharePips: 0n, amount: 0n };
  let sqrtAfter = pool.sqrtPriceX96;
  let mint0 = balance0;
  let mint1 = balance1;
  if (sized) {
    const tokenIn = sized.zeroForOne ? pool.token0.address : pool.token1.address;
    // The swap is encoded as a share of the router's balance; what it really spends is that share, rounded down.
    share = executableShare(sized.amountIn, sized.zeroForOne ? balance0 : balance1);
    const amountIn = share.amount;
    const quoteRun = await deps.simulate({
      chainId: chain.chainId,
      block: state.block,
      calls: [...prefix, exitCall, { to: chain.metaquoter, data: encodeQuote({ pool: pool.address, tokenIn, amountIn }) }],
    });
    const quoteResult = quoteRun?.at(-1);
    if (!quoteRun || !quoteRun.slice(0, -1).every((result) => result.ok)) return fail("EXIT_SIMULATION_FAILED");
    if (!quoteResult?.ok) return fail("QUOTE_FAILED");
    const quote = decodeQuote(quoteResult.data);
    swap = {
      tokenIn,
      tokenOut: sized.zeroForOne ? pool.token1.address : pool.token0.address,
      sharePips: share.sharePips,
      amountIn,
      quotedOut: quote.amountOut,
      minAmountOut: minimumOut(quote.amountOut, request.slippageBps),
      impactBps: priceMoveBps(pool.sqrtPriceX96, quote.sqrtPriceX96After),
      ticksCrossed: quote.initializedTicksCrossed,
    };
    sqrtAfter = quote.sqrtPriceX96After;
    mint0 = sized.zeroForOne ? balance0 - amountIn : balance0 + quote.amountOut;
    mint1 = sized.zeroForOne ? balance1 + quote.amountOut : balance1 - amountIn;
  }

  const deposit = depositedAmounts(sqrtAfter, newRange, mint0, mint1);
  const mintMins = mintMinimums(sqrtAfter, newRange, mint0, mint1, request.slippageBps);
  const stakeNewPosition = (request.stakeNewPosition ?? position.staked) && state.gauge !== null;
  const ops = buildRebalanceOps({
    metarouter: router,
    clFactory: chain.clFactory,
    wallet,
    position: positionInput,
    exitMinimums,
    funds: funds.map((fund) => ({ token: fund.token.toLowerCase(), amount: fund.amount })),
    swap: swap && sized
      ? { pool: pool.address, tokenIn: swap.tokenIn, sharePips: share.sharePips, minAmountOut: swap.minAmountOut }
      : null,
    mint: {
      token0: pool.token0.address,
      token1: pool.token1.address,
      tickSpacing: pool.tickSpacing,
      ...newRange,
      ...mintMins,
    },
    stakeNewPosition,
    deadline,
  });
  const data = encodeRebalanceExecute(ops, deadline);
  if (!verifyRebalanceRoundTrip(data, ops, deadline).ok) return fail("ROUND_TRIP_FAILED");

  const execute: SignableTx = { to: router, data, value: 0n };
  const guardContext: GuardContext = {
    chain,
    wallet,
    gauge: state.gauge?.address ?? null,
    tokens: [pool.token0.address, pool.token1.address],
    pool: pool.address,
    tokenId: position.tokenId,
    tickSpacing: pool.tickSpacing,
    fundAmounts: Object.fromEntries(funds.map((fund) => [fund.token.toLowerCase(), fund.amount])),
    range: newRange,
    minimums: {
      exit0: exitMinimums.amount0Min,
      exit1: exitMinimums.amount1Min,
      swapOut: swap?.minAmountOut ?? null,
      mint0: mintMins.amount0Min,
      mint1: mintMins.amount1Min,
    },
    swap: swap ? { tokenIn: swap.tokenIn, sharePips: share.sharePips } : null,
    staked: position.staked,
    stakeNew: stakeNewPosition,
  };
  if (![execute, ...permissions].every((tx) => guardRebalanceTx(tx, guardContext).ok)) return fail("GUARD_REFUSED");

  const blockers: PlanBlocker[] = [];
  const penalty = state.gauge?.penalty ?? { active: false, blocksLeft: 0n };
  if (position.staked && penalty.active) blockers.push("PENALTY_ACTIVE");
  if (swap && swap.impactBps > request.maxImpactBps) blockers.push("IMPACT_TOO_HIGH");
  // Minimums are the only price bound the batch carries: one at zero for a token that is expected leaves a move of
  // the price that way unprotected (a wide band against a narrow range), so it is not signed.
  const exitExpected = getAmountsForLiquidity({ sqrtRatioX96: pool.sqrtPriceX96, ...currentRange, liquidity: position.liquidity });
  if (lacksPriceProtection([
    { expected: exitExpected.amount0, minimum: exitMinimums.amount0Min },
    { expected: exitExpected.amount1, minimum: exitMinimums.amount1Min },
    { expected: deposit.amount0, minimum: mintMins.amount0Min },
    { expected: deposit.amount1, minimum: mintMins.amount1Min },
    ...(swap ? [{ expected: swap.quotedOut, minimum: swap.minAmountOut }] : []),
  ])) {
    blockers.push("NO_PRICE_PROTECTION");
  } else if (!swap) {
    // Without a swap only the minimums bound the price, and only if the amounts depend on it past the band.
    const nonNegative = (value: bigint) => (value > 0n ? value : 0n);
    const bound = batchPriceBound({
      sqrtPriceX96: pool.sqrtPriceX96,
      slippageBps: request.slippageBps,
      exitRange: currentRange,
      liquidity: position.liquidity,
      exitMinimums,
      extra0: nonNegative(balance0 - exitExpected.amount0),
      extra1: nonNegative(balance1 - exitExpected.amount1),
      newRange,
      mintMinimums: mintMins,
    });
    if (!bound.down || !bound.up) blockers.push("NO_PRICE_PROTECTION");
  }
  if (request.expectedSqrtPriceX96 !== undefined && priceMoveBps(request.expectedSqrtPriceX96, pool.sqrtPriceX96) > request.slippageBps) {
    blockers.push("PRICE_MOVED");
  }

  // 4. Permissions plus the batch, from the wallet, on the same block.
  const finalRun = await deps.simulate({ chainId: chain.chainId, block: state.block, calls: [...prefix, { from: wallet, to: router, data }] });
  const failed = finalRun?.find((result) => !result.ok);
  const simulation: RebalancePlan["simulation"] = !finalRun
    ? { status: "failed", reason: "SIMULATION_UNAVAILABLE" }
    : failed && !failed.ok
      ? { status: "failed", reason: failed.reason }
      : { status: "ok" };
  if (simulation.status === "failed") blockers.push("SIMULATION_FAILED");

  return {
    status: "ready",
    chainId: chain.chainId,
    tokenId: position.tokenId,
    block: state.block,
    deadline,
    sqrtPriceX96: pool.sqrtPriceX96,
    tick: pool.tick,
    pool,
    currentRange,
    newRange,
    slippageBps: request.slippageBps,
    exit: {
      amount0: received0,
      amount1: received1,
      owed0: toWallet0,
      owed1: toWallet1,
      owedToWallet: position.staked && !(state.gauge?.claimApproved ?? false),
      amount0Min: exitMinimums.amount0Min,
      amount1Min: exitMinimums.amount1Min,
      emissionsTo: position.staked ? (state.gauge?.claimApproved ? "router" : "wallet") : null,
      pendingEmissions: position.staked ? state.gauge?.pendingEmissions ?? null : null,
      staked: position.staked,
      penalty,
    },
    funds,
    swap,
    newPosition: { amount0: deposit.amount0, amount1: deposit.amount1, ...mintMins, liquidity: deposit.liquidity, staked: stakeNewPosition, gauge: state.gauge?.address ?? null },
    leftovers: { amount0: mint0 - deposit.amount0, amount1: mint1 - deposit.amount1 },
    permissions,
    execute,
    simulation,
    blockers,
  };
}
