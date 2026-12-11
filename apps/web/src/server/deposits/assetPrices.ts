import { storePrice } from "@/server/prices/price-store";
import { getCurrentTokenPricesByAddress } from "@/server/providers/alchemy";
import { applyPositionBreakEven, positionBreakEvenTokens } from "@/server/deposits/positionBreakEven";
import type { LiveSnapshotResult } from "@/server/live/snapshot";

export type PriceFetcher = (chainId: number, addresses: string[]) => Promise<{ data?: Array<{ address: string; prices?: Array<{ currency?: string; value: string; lastUpdatedAt?: string | null }> }> }>;

/**
 * Current USD price of each token, from the shared live read when it carries one and from the
 * price provider (short cache) for the rest. A token with no price is absent: never a stale or
 * invented one (spec 018 FR-005 for the AERO price, the same rule here).
 */
export async function readCurrentTokenPrices(input: {
  result: LiveSnapshotResult | null;
  chainId: number;
  tokens: Array<string | null>;
  fetchPrices?: PriceFetcher;
  /** Where accepted provider quotes are kept (default: the price store). */
  store?: typeof storePrice;
}): Promise<Map<string, number>> {
  const prices = new Map<string, number>();
  // A last-good copy is stale: its prices are not today's.
  const tokenInfo = input.result?.status === "ok" ? input.result.snapshot.tokenInfo ?? {} : {};
  const wanted = [...new Set(input.tokens.filter((token): token is string => Boolean(token)).map((token) => token.toLowerCase()))];
  for (const token of wanted) {
    const usd = tokenInfo[token]?.price?.usd;
    if (typeof usd === "number" && Number.isFinite(usd) && usd > 0) prices.set(token, usd);
  }
  const missing = wanted.filter((token) => !prices.has(token));
  if (missing.length === 0) return prices;
  try {
    const response = await (input.fetchPrices ?? (getCurrentTokenPricesByAddress as unknown as PriceFetcher))(input.chainId, missing);
    for (const item of response.data ?? []) {
      const usd = item.prices?.find((price) => price.currency?.toLowerCase() === "usd");
      const parsed = usd ? Number(usd.value) : Number.NaN;
      if (!Number.isFinite(parsed) || parsed <= 0) continue;
      const address = String(item.address).toLowerCase();
      prices.set(address, parsed);
      // Kept as a spot price at the quote's own time; a quote with no time is used but not stored.
      const pricedAt = usd?.lastUpdatedAt ? new Date(usd.lastUpdatedAt) : null;
      if (pricedAt && Number.isFinite(pricedAt.getTime())) {
        await (input.store ?? storePrice)({ chainId: input.chainId, tokenAddress: address, pricedAt, priceUsd: String(usd!.value), resolution: "spot", confidence: "high" })
          .catch(() => undefined);
      }
    }
  } catch {
    // Price provider down: those tokens stay without a price.
  }
  return prices;
}

/** Asset and capital break-even on rows that already carry the AERO block: one price read for them all. */
export async function applyLivePositionBreakEven<T extends Parameters<typeof applyPositionBreakEven>[0][number]>(
  rows: T[],
  input: { result: LiveSnapshotResult | null; chainId: number; fetchPrices?: PriceFetcher },
) {
  const prices = await readCurrentTokenPrices({ result: input.result, chainId: input.chainId, tokens: positionBreakEvenTokens(rows), fetchPrices: input.fetchPrices });
  return applyPositionBreakEven(rows, { result: input.result, prices });
}
