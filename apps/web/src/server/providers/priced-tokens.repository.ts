import { and, eq, inArray } from "drizzle-orm";

import { getDb } from "@/server/db/client";
import { pricePoints } from "@/server/db/schema";

/** Which of these tokens have had a price stored at least once. */
export async function readPreviouslyPricedTokens(chainId: number, addresses: string[]) {
  if (addresses.length === 0) return new Set<string>();

  const rows = await getDb()
    .selectDistinct({ tokenAddress: pricePoints.tokenAddress })
    .from(pricePoints)
    .where(and(eq(pricePoints.chainId, chainId), inArray(pricePoints.tokenAddress, addresses)));

  return new Set(rows.map((row) => row.tokenAddress.toLowerCase()));
}
