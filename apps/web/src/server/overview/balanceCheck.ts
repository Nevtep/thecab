import { readEngineV2SurfaceRows } from "@/server/analysis/engine-v2/materializers";
import { BALANCE_CHECK_SURFACE } from "@/server/analysis/engine-v2/materializers/dataview-materializers";

/**
 * Rebuilt versus on-chain wallet balances, as the last analysis stored them
 * (F7-T3). Read from the database only; differences carry no explanation.
 */
export type BalanceCheckStatus = "match" | "differs" | "unavailable";

export type BalanceCheckToken = {
  tokenAddress: string;
  tokenSymbol: string;
  status: "differs" | "on_chain_unavailable" | "rebuilt_incomplete";
  rebuiltDecimal: string | null;
  onChainDecimal: string | null;
  differenceDecimal: string | null;
  rebuiltRaw: string;
  onChainRaw: string | null;
  differenceRaw: string | null;
};

export type BalanceCheckResponse = {
  status: BalanceCheckStatus;
  block: string | null;
  matchCount: number;
  differsCount: number;
  unavailableCount: number;
  /** Transactions without a confirmed receipt: their movements were not counted. */
  unconfirmedReceiptCount: number;
  /** Wallet-sent transactions without fee data: the rebuilt ETH is incomplete. */
  missingFeeCount: number;
  /** Differences first, then tokens that could not be read or whose rebuild is incomplete. */
  tokens: BalanceCheckToken[];
};

type StoredSummary = Omit<BalanceCheckResponse, "tokens" | "unconfirmedReceiptCount" | "missingFeeCount">
  & { unconfirmedReceiptCount?: number; missingFeeCount?: number };

const isSummary = (row: Record<string, unknown>): row is StoredSummary => typeof row.matchCount === "number";

/** Null when no analysis has stored a check yet. */
export function toBalanceCheck(rows: Array<Record<string, unknown>> | null): BalanceCheckResponse | null {
  const summary = rows?.find(isSummary);
  if (!rows || !summary) return null;
  const tokens = rows.filter((row) => !isSummary(row)) as BalanceCheckToken[];
  const rank = (token: BalanceCheckToken) => (token.status === "differs" ? 0 : 1);
  return {
    status: summary.status,
    block: summary.block,
    matchCount: summary.matchCount,
    differsCount: summary.differsCount,
    unavailableCount: summary.unavailableCount,
    unconfirmedReceiptCount: summary.unconfirmedReceiptCount ?? 0,
    missingFeeCount: summary.missingFeeCount ?? 0,
    tokens: [...tokens].sort((a, b) => rank(a) - rank(b) || a.tokenSymbol.localeCompare(b.tokenSymbol)),
  };
}

export async function getBalanceCheck(input: { chainId: number; walletAddress: string }) {
  const rows = await readEngineV2SurfaceRows<Record<string, unknown>>({
    chainId: input.chainId,
    walletAddress: input.walletAddress,
    surface: BALANCE_CHECK_SURFACE,
    enabled: true,
  });
  return toBalanceCheck(rows);
}
