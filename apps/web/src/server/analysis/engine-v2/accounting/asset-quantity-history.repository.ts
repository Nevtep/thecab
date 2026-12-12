// Reads what the stored daily asset quantities are rebuilt from (spec 022 open question 2).
import { and, eq, inArray } from "drizzle-orm";

import { loadWalletBalanceHistory } from "@/server/analysis/engine-v2/accounting/wallet-balance-reconciliation";
import { getDb } from "@/server/db/client";
import { engineV2TokenMetadata } from "@/server/db/schema";
import type { AssetQuantityHistoryInput } from "@/server/analysis/engine-v2/materializers/asset-quantity-materializer";

/** The wallet's transactions with their time, and the decimals of every token they moved. */
export async function loadAssetQuantityHistoryInput(input: { chainId: number; walletAddress: string }): Promise<AssetQuantityHistoryInput> {
  const history = await loadWalletBalanceHistory({ chainId: input.chainId, walletAddress: input.walletAddress.toLowerCase() });
  const tokens = [...new Set(history.transactions.flatMap((tx) =>
    tx.movements.flatMap((movement) => (movement.assetType === "erc20" && movement.tokenAddress ? [movement.tokenAddress.toLowerCase()] : []))))];
  const metadata = tokens.length === 0
    ? []
    : await getDb().select({ tokenAddress: engineV2TokenMetadata.tokenAddress, decimals: engineV2TokenMetadata.decimals })
      .from(engineV2TokenMetadata)
      .where(and(eq(engineV2TokenMetadata.chainId, input.chainId), inArray(engineV2TokenMetadata.tokenAddress, tokens)));
  return {
    transactions: history.transactions.map((tx) => ({ ...tx, occurredAt: tx.blockTimestamp })),
    decimalsByToken: new Map(metadata.flatMap((row) => (row.decimals === null ? [] : [[row.tokenAddress.toLowerCase(), row.decimals] as const]))),
  };
}
