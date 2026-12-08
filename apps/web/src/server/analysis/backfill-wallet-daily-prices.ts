import { and, eq, inArray, sql } from "drizzle-orm";

import { backfillDailyPrices, priceUnknownTokens, tokensToBackfill } from "@/server/analysis/backfill-daily-prices";
import { getDb } from "@/server/db/client";
import {
  canonicalAssetMovements,
  canonicalTransactions,
} from "@/server/db/schema";
import { readDaysWithoutProviderPrice, readPricedTokenAddresses, readPrices, storePrice } from "@/server/prices/price-store";
import { getCurrentTokenPricesByAddress, getHistoricalTokenPricesByAddress } from "@/server/providers/alchemy";

// Native ETH movements are valued with the WETH price.
const BASE_WETH_ADDRESS = "0x4200000000000000000000000000000000000006";

/** Daily prices from the wallet's first movement for every token it held. */
export async function backfillWalletDailyPrices(input: { chainId: number; walletAddress: string }) {
  const db = getDb();
  const walletAddress = input.walletAddress.toLowerCase();
  const moved = await db
    .select({
      assetType: canonicalAssetMovements.assetType,
      tokenAddress: canonicalAssetMovements.tokenAddress,
      firstDay: sql<string>`to_char(min(${canonicalTransactions.blockTimestamp}) at time zone 'UTC', 'YYYY-MM-DD')`,
    })
    .from(canonicalAssetMovements)
    .innerJoin(canonicalTransactions, eq(canonicalAssetMovements.canonicalTransactionId, canonicalTransactions.id))
    .where(and(
      eq(canonicalAssetMovements.chainId, input.chainId),
      eq(canonicalAssetMovements.walletAddress, walletAddress),
      inArray(canonicalAssetMovements.assetType, ["erc20", "native"]),
      inArray(canonicalAssetMovements.direction, ["in", "out"]),
    ))
    .groupBy(canonicalAssetMovements.assetType, canonicalAssetMovements.tokenAddress);

  const movedAddresses = moved.flatMap((row) => {
    if (row.assetType === "native") return input.chainId === 8453 ? [BASE_WETH_ADDRESS] : [];
    return row.tokenAddress ? [row.tokenAddress.toLowerCase()] : [];
  });
  if (movedAddresses.length === 0) return { storedCount: 0, failedTokenAddresses: [] };

  const pricedTokenAddresses = await priceUnknownTokens({
    tokenAddresses: movedAddresses,
    readPricedTokenAddresses: (addresses) => readPricedTokenAddresses(input.chainId, addresses),
    fetchCurrentPrices: async (addresses) =>
      (await getCurrentTokenPricesByAddress(input.chainId, addresses)).data ?? [],
    storePrice: async (row) => {
      await storePrice({
        ...row,
        chainId: input.chainId,
        resolution: "spot",
        confidence: "high",
        metadataJson: { provider: "alchemy", backfill: true },
      });
    },
  });
  const tokenAddresses = tokensToBackfill({
    heldTokenAddresses: movedAddresses,
    pricedTokenAddresses,
    answeredWithoutPriceAddresses: (await readDaysWithoutProviderPrice(input.chainId, movedAddresses))
      .map((row) => row.tokenAddress),
  });
  if (tokenAddresses.length === 0) return { storedCount: 0, failedTokenAddresses: [] };

  return backfillTokenDailyPrices({
    chainId: input.chainId,
    tokenAddresses,
    startDayUtc: moved.map((row) => row.firstDay).sort()[0]!,
  });
}

/** Asks the provider only the days not stored yet, and stores what it answers. */
export async function backfillTokenDailyPrices(input: { chainId: number; tokenAddresses: string[]; startDayUtc: string }) {
  return backfillDailyPrices({
    tokenAddresses: input.tokenAddresses,
    startDayUtc: input.startDayUtc,
    // Today has no closing price yet.
    endDayUtc: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    readPricedDays: async (addresses) => {
      // Days already settled: priced, or known to have no price at the provider.
      const rows = [
        ...await readPrices({ chainId: input.chainId, tokenAddresses: addresses, resolutions: ["daily"], storedOnly: true }),
        ...await readDaysWithoutProviderPrice(input.chainId, addresses),
      ];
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
    storeMiss: async (row) => {
      await storePrice({
        chainId: input.chainId,
        tokenAddress: row.tokenAddress,
        pricedAt: row.pricedAt,
        priceUsd: null,
        resolution: "daily",
        metadataJson: { provider: "alchemy", backfill: true, reason: row.reason },
      });
    },
  });
}
