/** The only reader and writer of stored prices. */
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";

import { toPricePointValues } from "@/server/analysis/engine-v2/enrichment/pricing.worker";
import { getDb } from "@/server/db/client";
import { engineV2PricePoints } from "@/server/db/schema";
import { closestPrice } from "@/server/prices/closest-price";

export type PriceResolution = "historical" | "daily" | "hourly" | "spot";

export type StoredPrice = {
  id: string;
  tokenAddress: string;
  pricedAt: Date;
  priceUsd: string;
  resolution: string;
  confidence: string | null;
  status: string;
};

const normalize = (addresses: string[]) => [...new Set(addresses.map((address) => address.toLowerCase()))];

/** Resolved prices of these tokens, oldest first. */
export async function readPrices(input: {
  chainId: number;
  tokenAddresses: string[];
  startAt?: Date;
  endAt?: Date;
  resolutions?: PriceResolution[];
}): Promise<StoredPrice[]> {
  if (input.tokenAddresses.length === 0) return [];

  const rows = await getDb()
    .select({
      id: engineV2PricePoints.id,
      tokenAddress: engineV2PricePoints.tokenAddress,
      pricedAt: engineV2PricePoints.pricedAt,
      priceUsd: engineV2PricePoints.priceUsd,
      resolution: engineV2PricePoints.resolution,
      confidence: engineV2PricePoints.confidence,
      status: engineV2PricePoints.status,
    })
    .from(engineV2PricePoints)
    .where(and(
      eq(engineV2PricePoints.chainId, input.chainId),
      inArray(engineV2PricePoints.tokenAddress, normalize(input.tokenAddresses)),
      eq(engineV2PricePoints.status, "resolved"),
      isNotNull(engineV2PricePoints.priceUsd),
      isNotNull(engineV2PricePoints.pricedAt),
      input.startAt ? gte(engineV2PricePoints.pricedAt, input.startAt) : undefined,
      input.endAt ? lte(engineV2PricePoints.pricedAt, input.endAt) : undefined,
      input.resolutions ? inArray(engineV2PricePoints.resolution, input.resolutions) : undefined,
    ))
    // Resolution breaks ties between prices of the same instant.
    .orderBy(asc(engineV2PricePoints.tokenAddress), asc(engineV2PricePoints.pricedAt), asc(engineV2PricePoints.resolution));

  return rows as StoredPrice[];
}

/** Daily history the provider answered it does not have. */
export async function readDaysWithoutProviderPrice(chainId: number, tokenAddresses: string[]) {
  if (tokenAddresses.length === 0) return [];

  const rows = await getDb()
    .select({ tokenAddress: engineV2PricePoints.tokenAddress, pricedAt: engineV2PricePoints.pricedAt })
    .from(engineV2PricePoints)
    .where(and(
      eq(engineV2PricePoints.chainId, chainId),
      inArray(engineV2PricePoints.tokenAddress, normalize(tokenAddresses)),
      eq(engineV2PricePoints.resolution, "daily"),
      isNull(engineV2PricePoints.priceUsd),
      sql`${engineV2PricePoints.metadataJson}->>'reason' = 'provider_has_no_price'`,
    ));

  return rows as Array<{ tokenAddress: string; pricedAt: Date }>;
}

/** Which of these tokens have had a price stored at least once. */
export async function readPricedTokenAddresses(chainId: number, tokenAddresses: string[]) {
  if (tokenAddresses.length === 0) return new Set<string>();

  const rows = await getDb()
    .selectDistinct({ tokenAddress: engineV2PricePoints.tokenAddress })
    .from(engineV2PricePoints)
    .where(and(
      eq(engineV2PricePoints.chainId, chainId),
      inArray(engineV2PricePoints.tokenAddress, normalize(tokenAddresses)),
      isNotNull(engineV2PricePoints.priceUsd),
    ));

  return new Set(rows.map((row) => row.tokenAddress.toLowerCase()));
}

/** A provider price for the same token, time, source and resolution replaces the stored one. */
export async function storePrice(input: {
  chainId: number;
  tokenAddress: string;
  pricedAt: Date;
  priceUsd: string | null;
  resolution: PriceResolution;
  confidence?: "high" | "medium" | "low";
  metadataJson?: Record<string, unknown>;
}) {
  const values = toPricePointValues({ ...input, sourceProvider: "alchemy" });
  const insert = getDb().insert(engineV2PricePoints).values(values);

  await insert.onConflictDoUpdate({
    // A missing price only replaces another missing one, never a known price.
    setWhere: values.priceUsd === null ? isNull(engineV2PricePoints.priceUsd) : undefined,
    target: [
      engineV2PricePoints.chainId,
      engineV2PricePoints.tokenAddress,
      engineV2PricePoints.pricedAt,
      engineV2PricePoints.sourceProvider,
      engineV2PricePoints.resolution,
    ],
    set: {
      priceUsd: values.priceUsd,
      status: values.status,
      confidence: values.confidence,
      metadataJson: values.metadataJson,
    },
  });
}

/**
 * What is already stored around a moment: the closest resolved price, or else a
 * recorded miss so the provider is not asked again.
 */
export async function findStoredPriceNear(input: { chainId: number; tokenAddress: string; at: Date; maxDistanceMs: number }) {
  const rows = await getDb()
    .select()
    .from(engineV2PricePoints)
    .where(and(
      eq(engineV2PricePoints.chainId, input.chainId),
      eq(engineV2PricePoints.tokenAddress, input.tokenAddress.toLowerCase()),
      gte(engineV2PricePoints.pricedAt, new Date(input.at.getTime() - input.maxDistanceMs)),
      lte(engineV2PricePoints.pricedAt, new Date(input.at.getTime() + input.maxDistanceMs)),
    ));
  const timed = rows.flatMap((row) => (row.pricedAt ? [{ ...row, pricedAt: row.pricedAt }] : []));
  const resolved = timed.filter((row) => row.status === "resolved" && row.priceUsd !== null);
  return closestPrice(resolved.length > 0 ? resolved : timed, input.at, input.maxDistanceMs);
}
