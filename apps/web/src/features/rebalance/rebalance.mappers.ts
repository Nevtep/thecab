import { formatUnits, parseUnits } from "viem";

import { getExplorerTxUrl } from "@/chains/chains";
import { getRebalanceChain } from "@/chains/rebalance";
import { guardRebalanceTx } from "@/rebalance/guard";
import type { TickRange } from "@/rebalance/tickMath";

import type { RebalancePlanDto, RebalancePlanRequestBody, RebalanceStateDto, SignableTxDto } from "./rebalance.types";

/** Codes the rebalance API answers with; each has a translated message under `rebalance:errors`. */
export const REBALANCE_ERROR_CODES = [
  "UNSUPPORTED_CHAIN",
  "POSITION_UNAVAILABLE",
  "NOT_OWNER",
  "POOL_UNAVAILABLE",
  "GAUGE_UNVERIFIED",
  "GAUGE_UNREADABLE",
  "PENALTY_UNREADABLE",
  "INVALID_RANGE",
  "EMPTY_POSITION",
  "FUND_TOKEN_NOT_IN_POOL",
  "INSUFFICIENT_BALANCE",
  "DUPLICATE_FUND_TOKEN",
  "NO_ACTIVE_LIQUIDITY",
  "EXIT_SIMULATION_FAILED",
  "QUOTE_FAILED",
  "ROUND_TRIP_FAILED",
  "GUARD_REFUSED",
  "VALIDATION_FAILED",
  "UNAUTHORIZED",
  "REBALANCE_PLAN_FAILED",
  "REBALANCE_CONTEXT_FAILED",
  "USER_REJECTED",
  "TX_REVERTED",
  "WRONG_WALLET",
] as const;

const KNOWN = new Set<string>(REBALANCE_ERROR_CODES);

export function rebalanceErrorKey(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  return KNOWN.has(code) ? `errors.${code}` : "errors.UNKNOWN";
}

export type FundAmount = { status: "ok"; amount: bigint } | { status: "invalid" } | { status: "exceeds" };

/** An amount typed in token units, exact to the token's decimals; empty adds nothing. */
export function parseFundAmount(text: string, decimals: number, available: bigint): FundAmount {
  const normalized = text.trim().replace(",", ".");
  if (normalized === "") return { status: "ok", amount: 0n };
  const fraction = normalized.split(".")[1] ?? "";
  if (!/^\d+(\.\d+)?$/.test(normalized) || fraction.length > decimals) return { status: "invalid" };
  const amount = parseUnits(normalized, decimals);
  return amount > available ? { status: "exceeds" } : { status: "ok", amount };
}

export function buildPlanRequest(input: {
  chainId: number;
  walletAddress: string;
  tokenId: string;
  range: TickRange;
  slippageBps: number;
  maxImpactBps: number;
  addFunds: boolean;
  funds: Array<{ token: string; amount: bigint }>;
  expectedSqrtPriceX96?: string;
}): RebalancePlanRequestBody {
  return {
    chainId: input.chainId,
    walletAddress: input.walletAddress.toLowerCase(),
    tokenId: input.tokenId,
    tickLower: input.range.tickLower,
    tickUpper: input.range.tickUpper,
    slippageBps: input.slippageBps,
    maxImpactBps: input.maxImpactBps,
    funds: input.addFunds ? input.funds.filter((fund) => fund.amount > 0n).map((fund) => ({ token: fund.token, amount: fund.amount.toString() })) : [],
    ...(input.expectedSqrtPriceX96 ? { expectedSqrtPriceX96: input.expectedSqrtPriceX96 } : {}),
  };
}

/** The body the user reviewed, asked again at signing with the reviewed pool price as the expected one. */
export function rebuildRequest(reviewed: RebalancePlanRequestBody, plan: { sqrtPriceX96: string }): RebalancePlanRequestBody {
  return { ...reviewed, expectedSqrtPriceX96: plan.sqrtPriceX96 };
}

/**
 * Lets only the newest request land: `begin` before asking, `isCurrent` when the answer arrives, `invalidate` when
 * the user edits anything, so an older or pre-edit answer is dropped instead of shown as the plan to sign.
 */
export function createLatestGate() {
  let latest = 0;
  return {
    begin: () => (latest += 1),
    isCurrent: (token: number) => token === latest,
    invalidate: () => {
      latest += 1;
    },
  };
}

/** A raw integer amount as a decimal string in token units. */
export function tokenAmount(raw: string | null | undefined, decimals: number) {
  return raw === null || raw === undefined ? null : formatUnits(BigInt(raw), decimals);
}

export function explorerTxUrl(chainId: number, txHash: string) {
  return getExplorerTxUrl(chainId, txHash);
}

/** The code of an error thrown while signing; a rejection in the wallet is `USER_REJECTED`. */
export function walletErrorCode(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; current && depth < 6; depth += 1) {
    const entry = current as { name?: string; code?: number; cause?: unknown };
    if (entry.name === "UserRejectedRequestError" || entry.code === 4001) return "USER_REJECTED";
    current = entry.cause;
  }
  return error instanceof Error && KNOWN.has(error.message) ? error.message : "UNKNOWN";
}

/**
 * The same allow-list the server applies, run again in the browser on what is about to be signed (fase 8, S8). The
 * server answer being checked supplies only the minimums it shows. What the user chose (chain, wallet, range, fund
 * amounts) comes from the request they reviewed; the position, its pool, spacing, tokens and gauge come from the
 * state the panel loaded for the position it was opened for. Any disagreement refuses.
 */
export function guardPlanTx(
  plan: RebalancePlanDto,
  reviewed: RebalancePlanRequestBody,
  opened: Pick<RebalanceStateDto, "chainId" | "position" | "pool" | "gauge">,
  tx: SignableTxDto,
): boolean {
  const chain = getRebalanceChain(reviewed.chainId);
  if (!chain || plan.chainId !== reviewed.chainId || opened.chainId !== reviewed.chainId) return false;
  if (plan.tokenId !== opened.position.tokenId || reviewed.tokenId !== opened.position.tokenId) return false;
  if (plan.pool.address.toLowerCase() !== opened.pool.address.toLowerCase()) return false;
  return guardRebalanceTx(
    { to: tx.to, data: tx.data, value: BigInt(tx.value) },
    {
      chain,
      wallet: reviewed.walletAddress.toLowerCase(),
      gauge: opened.gauge?.address ?? null,
      tokens: [opened.pool.token0.address, opened.pool.token1.address],
      pool: opened.pool.address,
      tokenId: BigInt(opened.position.tokenId),
      tickSpacing: opened.pool.tickSpacing,
      fundAmounts: Object.fromEntries(reviewed.funds.map((fund) => [fund.token.toLowerCase(), BigInt(fund.amount)])),
      range: { tickLower: reviewed.tickLower, tickUpper: reviewed.tickUpper },
      minimums: {
        exit0: BigInt(plan.exit.amount0Min),
        exit1: BigInt(plan.exit.amount1Min),
        swapOut: plan.swap ? BigInt(plan.swap.minAmountOut) : null,
        mint0: BigInt(plan.newPosition.amount0Min),
        mint1: BigInt(plan.newPosition.amount1Min),
      },
      swap: plan.swap ? { tokenIn: plan.swap.tokenIn, sharePips: BigInt(plan.swap.sharePips) } : null,
      staked: opened.position.staked,
      stakeNew: plan.newPosition.staked,
    },
  ).ok;
}

/**
 * The account a transaction is sent from must be the position's wallet; checked right before each send, since the
 * user may switch accounts while earlier receipts are awaited.
 */
export function assertSender(connected: string | undefined, wallet: string): `0x${string}` {
  if (!connected || connected.toLowerCase() !== wallet.toLowerCase()) throw new Error("WRONG_WALLET");
  return wallet.toLowerCase() as `0x${string}`;
}

/** An edit drops a preview in flight, so its spinner stops; a signing phase is never interrupted by it. */
export function phaseAfterInvalidate<Phase extends string>(phase: Phase): Phase | "idle" {
  return phase === "previewing" ? "idle" : phase;
}

/**
 * Waits for a submitted transaction. Once the wallet returned a hash the transaction exists: a failure to read its
 * receipt is `unknown`, never "nothing was signed", and the hash is kept so it can be followed in the explorer.
 */
export async function awaitSubmitted(hash: string, wait: (hash: string) => Promise<"success" | "reverted">) {
  try {
    return { status: (await wait(hash)) === "success" ? "confirmed" : "reverted", hash } as const;
  } catch {
    return { status: "unknown", hash } as const;
  }
}
