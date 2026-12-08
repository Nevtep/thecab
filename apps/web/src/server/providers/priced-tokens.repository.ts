import { and, eq, inArray, isNotNull } from "drizzle-orm";

import { getDb } from "@/server/db/client";
import { engineV2PricePoints, pricePoints } from "@/server/db/schema";

/** Which of these tokens have had a price stored at least once, in either price history. */
export async function readPreviouslyPricedTokens(chainId: number, addresses: string[]) {
  if (addresses.length === 0) return new Set<string>();

  const [rows, engineV2Rows] = await Promise.all([
    getDb()
      .selectDistinct({ tokenAddress: pricePoints.tokenAddress })
      .from(pricePoints)
      .where(and(eq(pricePoints.chainId, chainId), inArray(pricePoints.tokenAddress, addresses))),
    getDb()
      .selectDistinct({ tokenAddress: engineV2PricePoints.tokenAddress })
      .from(engineV2PricePoints)
      .where(and(
        eq(engineV2PricePoints.chainId, chainId),
        inArray(engineV2PricePoints.tokenAddress, addresses),
        isNotNull(engineV2PricePoints.priceUsd),
      )),
  ]);

  return new Set([...rows, ...engineV2Rows].map((row) => row.tokenAddress.toLowerCase()));
}
