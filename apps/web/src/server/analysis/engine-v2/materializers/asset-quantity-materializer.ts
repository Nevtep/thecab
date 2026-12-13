import { getSupportedChain, NATIVE_TOKEN_ADDRESS } from "@/chains/chains";
import { buildAssetQuantityHistory, type QuantityTransaction } from "@/server/analysis/engine-v2/accounting/asset-quantities";
import type { WalletBalanceReconciliation } from "@/server/analysis/engine-v2/accounting/wallet-balance-reconciliation";
import { buildPositionHistories, type OverviewDepositHistoryRow, type OverviewStrategyHistoryRow } from "@/server/analysis/position-quantities";
import { aeroTokenAddresses } from "@/server/deposits/aeroBreakEven";

import type { EngineV2ReadModelRowInput } from "./activity-materializer";
import type { EngineV2MaterializationContext } from "./load-materialization-context";

/** Surface of the stored daily quantity per asset (spec 017 FR-012, spec 022 FR-001 and FR-005). */
export const ASSET_QUANTITIES_SURFACE = "asset_quantities";
export const ASSET_QUANTITIES_SUMMARY_KEY = `${ASSET_QUANTITIES_SURFACE}:summary`;

/** What the wallet's stored history gives the quantity history: its transactions and token decimals. */
export type AssetQuantityHistoryInput = {
  transactions: QuantityTransaction[];
  /** Decimals of the tokens the wallet moved, by lowercase address. */
  decimalsByToken: ReadonlyMap<string, number>;
};

type PositionRow = { surface: string; rowKey: string; rowJson: Record<string, unknown> };

const asString = (value: unknown) => (typeof value === "string" && value.length > 0 ? value.toLowerCase() : null);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/** Tokens that stand for a position (strategy shares, basic pool LP tokens), not for an asset. */
function positionReceiptTokens(deposits: OverviewDepositHistoryRow[], strategies: OverviewStrategyHistoryRow[]) {
  const tokens = new Set<string>();
  for (const strategy of strategies) {
    const wrapper = asString(strategy.wrapperAddress);
    if (wrapper) tokens.add(wrapper);
  }
  for (const deposit of deposits) {
    // A basic pool has no position NFT: its pool address is the LP token the wallet holds.
    if (deposit.tokenId === null) {
      const poolAddress = asString(deposit.poolId?.split(":").at(-1));
      if (poolAddress) tokens.add(poolAddress);
    }
  }
  return tokens;
}

/**
 * The stored daily quantity per asset of a wallet: one summary row and one row per token. Every row
 * carries `chainId`, a coverage state and its reason codes, and keeps a token's quantity only on
 * the days it changes (a day without a point holds the previous quantity). `rows` are the
 * deposit, strategy and governance rows materialized in the same run. Nothing here reads a price.
 */
export function materializeAssetQuantityRows(input: {
  chainId: number;
  walletAddress: string;
  rows: PositionRow[];
  history: AssetQuantityHistoryInput | null;
  context: EngineV2MaterializationContext;
  reconciliation: WalletBalanceReconciliation | null | "failed";
  asOf: Date;
}): EngineV2ReadModelRowInput[] {
  if (!input.history || input.history.transactions.length === 0) return [];
  const wallet = input.walletAddress.toLowerCase();
  const deposits = input.rows.filter((row) => row.surface === "deposits").map((row) => row.rowJson as unknown as OverviewDepositHistoryRow);
  const strategies = input.rows.filter((row) => row.surface === "strategies").map((row) => row.rowJson as unknown as OverviewStrategyHistoryRow);
  const { positions } = buildPositionHistories({ depositRows: deposits, strategyRows: strategies });

  const hasLock = input.rows.some((row) => row.surface === "governance" && row.rowKey.startsWith("lock:"));
  const differing = input.reconciliation && input.reconciliation !== "failed"
    ? new Set(input.reconciliation.rows.filter((item) => item.status === "differs").map((item) => item.tokenAddress))
    : undefined;
  const history = buildAssetQuantityHistory({
    chainId: input.chainId,
    walletAddress: wallet,
    asOfDay: dayOf(input.asOf),
    transactions: input.history.transactions,
    positions,
    excludedTokens: positionReceiptTokens(deposits, strategies),
    decimalsOf: (token) => input.history!.decimalsByToken.get(token) ?? input.context.tokenMetadataByAddress.get(token)?.decimals ?? null,
    lockedTokens: hasLock ? aeroTokenAddresses(input.chainId) : undefined,
    differingTokens: differing,
  });

  const chain = getSupportedChain(input.chainId);
  const symbolOf = (token: string) => token === NATIVE_TOKEN_ADDRESS
    ? chain?.nativeSymbol ?? null
    : input.context.tokenMetadataByAddress.get(token)?.symbol ?? chain?.coreTokens[token] ?? null;
  const base = { chainId: input.chainId, walletAddress: wallet, surface: ASSET_QUANTITIES_SURFACE, sourceDomainEventId: null, confidence: "high", evidenceJson: {} };
  const tokenRows = history.tokens.map((token) => ({
    ...base,
    rowKey: `${ASSET_QUANTITIES_SURFACE}:${token.tokenAddress}`,
    coverageStatus: token.reasonCodes.length > 0 ? "partial" : "full",
    rowJson: {
      chainId: input.chainId,
      tokenAddress: token.tokenAddress,
      symbol: symbolOf(token.tokenAddress),
      decimals: token.decimals,
      points: token.points,
      reasonCodes: token.reasonCodes,
    },
  }));
  const partial = tokenRows.some((row) => row.coverageStatus === "partial") || history.reasonCodes.length > 0;
  return [
    {
      ...base,
      rowKey: ASSET_QUANTITIES_SUMMARY_KEY,
      coverageStatus: partial ? "partial" : "full",
      rowJson: {
        chainId: input.chainId,
        asOfDay: history.asOfDay,
        asOf: input.asOf.toISOString(),
        tokenCount: tokenRows.length,
        unresolvedTokens: history.unresolvedTokens,
        reasonCodes: history.reasonCodes,
      },
    },
    ...tokenRows,
  ];
}
