import { and, eq, inArray, sql } from "drizzle-orm";

import { backfillDailyPrices } from "@/server/analysis/backfill-daily-prices";
import { getDb } from "@/server/db/client";
import {
  canonicalAssetMovements,
  canonicalTransactions,
  engineV2PricePoints,
  pricePoints,
} from "@/server/db/schema";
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

  const priced = await Promise.all([pricePoints, engineV2PricePoints].map((table) => db
    .selectDistinct({ tokenAddress: table.tokenAddress })
    .from(table)
    .where(and(eq(table.chainId, input.chainId), inArray(table.tokenAddress, movedAddresses)))));
  const tokenAddresses = [...new Set(priced.flat().map((row) => row.tokenAddress.toLowerCase()))];
  if (tokenAddresses.length === 0) return { storedCount: 0, failedTokenAddresses: [] };

  return backfillDailyPrices({
    tokenAddresses,
    startDayUtc: moved.map((row) => row.firstDay).sort()[0]!,
    // Today has no closing price yet.
    endDayUtc: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    readPricedDays: async (addresses) => {
      const rows = await db
        .select({ tokenAddress: pricePoints.tokenAddress, pricedAt: pricePoints.pricedAt })
        .from(pricePoints)
        .where(and(
          eq(pricePoints.chainId, input.chainId),
          inArray(pricePoints.tokenAddress, addresses),
          inArray(pricePoints.resolution, ["daily", "1d"]),
        ));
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
      await db.insert(pricePoints).values({
        chainId: input.chainId,
        tokenAddress: row.tokenAddress,
        pricedAt: row.pricedAt,
        source: "alchemy",
        resolution: "daily",
        confidence: "high",
        priceUsd: row.priceUsd,
        metadataJson: { provider: "alchemy", backfill: true },
      }).onConflictDoNothing();
    },
  });
}
