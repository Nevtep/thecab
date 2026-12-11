import { formatUnits, parseUnits } from "viem";

import { getExplorerTxUrl } from "@/chains/chains";
import type { TickRange } from "@/rebalance/tickMath";

import type { RebalancePlanRequestBody } from "./rebalance.types";

/** Codes the rebalance API answers with; each has a translated message under `rebalance:errors`. */
export const REBALANCE_ERROR_CODES = [
  "UNSUPPORTED_CHAIN",
  "POSITION_UNAVAILABLE",
  "NOT_OWNER",
  "POOL_UNAVAILABLE",
  "GAUGE_UNVERIFIED",
  "PENALTY_UNREADABLE",
  "INVALID_RANGE",
  "EMPTY_POSITION",
  "FUND_TOKEN_NOT_IN_POOL",
  "INSUFFICIENT_BALANCE",
  "NO_ACTIVE_LIQUIDITY",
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
