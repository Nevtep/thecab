import { and, eq, inArray, sql } from "drizzle-orm";

import { backfillDailyPrices } from "@/server/analysis/backfill-daily-prices";
import { getDb } from "@/server/db/client";
import {
  canonicalAssetMovements,
  canonicalTransactions,
} from "@/server/db/schema";
import { readPricedTokenAddresses, readPrices, storePrice } from "@/server/prices/price-store";
import { getHistoricalTokenPricesByAddress } from "@/server/providers/alchemy";

/** Daily prices from the wallet's first movement for every token it moved that has a known price. */
export async function backfillWalletDailyPrices(input: { chainId: number; walletAddress: string }) {
  const db = getDb();
  const walletAddress = input.walletAddress.toLowerCase();
  const moved = await db
    .select({
      tokenAddress: canonicalAssetMovements.tokenAddress,
      firstDay: sql<string>`to_char(min(${canonicalTransactions.blockTimestamp}) at time zone 'UTC', 'YYYY-MM-DD')`,
    })
    .from(canonicalAssetMovements)
    .innerJoin(canonicalTransactions, eq(canonicalAssetMovements.canonicalTransactionId, canonicalTransactions.id))
    .where(and(
      eq(canonicalAssetMovements.chainId, input.chainId),
      eq(canonicalAssetMovements.walletAddress, walletAddress),
      eq(canonicalAssetMovements.assetType, "erc20"),
      inArray(canonicalAssetMovements.direction, ["in", "out"]),
    ))
    .groupBy(canonicalAssetMovements.tokenAddress);

  const movedAddresses = moved.flatMap((row) => (row.tokenAddress ? [row.tokenAddress.toLowerCase()] : []));
  if (movedAddresses.length === 0) return { storedCount: 0, failedTokenAddresses: [] };

  const tokenAddresses = [...await readPricedTokenAddresses(input.chainId, movedAddresses)];
  if (tokenAddresses.length === 0) return { storedCount: 0, failedTokenAddresses: [] };

  return backfillDailyPrices({
    tokenAddresses,
    startDayUtc: moved.map((row) => row.firstDay).sort()[0]!,
    // Today has no closing price yet.
    endDayUtc: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    readPricedDays: async (addresses) => {
      const rows = await readPrices({ chainId: input.chainId, tokenAddresses: addresses, resolutions: ["daily"] });
      const days = new Map<string, Set<string>>();
      for (const row of rows) {
        const address = row.tokenAddress.toLowerCase();
        days.set(address, (days.get(address) ?? new Set()).add(row.pricedAt.toISOString().slice(0, 10)));
      }
      return days;
    },
    fetchDailyPrices: async (request) =>
      (await getHistoricalTokenPricesByAddress(input.chainId, { ...request, interval: "1d" })).data ?? [],
    storePrice: async (row) => {
      await storePrice({
        chainId: input.chainId,
        tokenAddress: row.tokenAddress,
        pricedAt: row.pricedAt,
        priceUsd: row.priceUsd,
        resolution: "daily",
        confidence: "high",
        metadataJson: { provider: "alchemy", backfill: true },
      });
    },
  });
}
