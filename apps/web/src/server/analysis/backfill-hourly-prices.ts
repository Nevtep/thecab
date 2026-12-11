/**
 * Hourly USD prices of the tokens of the wallet's open concentrated deposits (spec 020 FR-003): the price history
 * the out-of-range panel reads its 1h and 4h candles and its 24 h and 7 d realized volatility from. Workers only:
 * request paths read the stored prices (`AGENTS.md`).
 */
import { readEngineV2SurfaceRows } from "@/server/analysis/engine-v2/materializers";
import type { DepositDetailView } from "@/server/deposits/deposits.types";
import { readPrices, storePrice } from "@/server/prices/price-store";
import { getHistoricalTokenPricesByAddress } from "@/server/providers/alchemy";

const HOUR_MS = 60 * 60 * 1000;
/** 4h moving average of 99 candles: 396 hours, plus one day of margin. */
export const HOURLY_HISTORY_HOURS = 17 * 24;

type PricePoint = { timestamp: string; value: string };

export async function backfillHourlyPrices(input: {
  tokenAddresses: string[];
  now: Date;
  hours: number;
  readPricedHours: (tokenAddresses: string[]) => Promise<Map<string, Set<number>>>;
  fetchHourlyPrices: (request: { address: string; startTime: string; endTime: string }) => Promise<PricePoint[]>;
  storePrice: (row: { tokenAddress: string; pricedAt: Date; priceUsd: string }) => Promise<void>;
}) {
  const tokenAddresses = [...new Set(input.tokenAddresses.map((address) => address.toLowerCase()))];
  const last = Math.floor(input.now.getTime() / HOUR_MS) * HOUR_MS;
  const window = Array.from({ length: input.hours + 1 }, (_, index) => last - (input.hours - index) * HOUR_MS);
  const priced = await input.readPricedHours(tokenAddresses);

  let storedCount = 0;
  const failedTokenAddresses: string[] = [];
  for (const address of tokenAddresses) {
    const missing = new Set(window.filter((hour) => !priced.get(address)?.has(hour)));
    if (missing.size === 0) continue;
    const hours = [...missing];
    try {
      const points = await input.fetchHourlyPrices({
        address,
        startTime: new Date(hours[0]!).toISOString(),
        endTime: new Date(hours[hours.length - 1]!).toISOString(),
      });
      for (const point of points) {
        const time = Date.parse(point.timestamp);
        const price = Number(point.value);
        // Only an on-the-hour price of a missing hour is a candle close.
        if (!Number.isFinite(price) || price <= 0 || !missing.delete(time)) continue;
        await input.storePrice({ tokenAddress: address, pricedAt: new Date(time), priceUsd: point.value });
        storedCount += 1;
      }
    } catch {
      failedTokenAddresses.push(address);
    }
  }
  return { storedCount, failedTokenAddresses };
}

/** Token addresses of open concentrated deposits, lowercased and unique. */
export function openConcentratedDepositTokens(rows: Array<Pick<DepositDetailView, "poolKind" | "status" | "token0Address" | "token1Address">>) {
  const tokens = rows
    .filter((row) => row.poolKind === "cl" && row.status !== "closed" && row.token0Address && row.token1Address)
    .flatMap((row) => [row.token0Address!, row.token1Address!].map((address) => address.toLowerCase()));
  return [...new Set(tokens)];
}

export async function backfillWalletHourlyPrices(input: { chainId: number; walletAddress: string; now?: Date }) {
  const rows = await readEngineV2SurfaceRows<DepositDetailView>({
    chainId: input.chainId,
    walletAddress: input.walletAddress.toLowerCase(),
    surface: "deposits",
  });
  const tokenAddresses = openConcentratedDepositTokens(rows ?? []);
  if (tokenAddresses.length === 0) return { storedCount: 0, failedTokenAddresses: [] };
  const now = input.now ?? new Date();
  return backfillHourlyPrices({
    tokenAddresses,
    now,
    hours: HOURLY_HISTORY_HOURS,
    readPricedHours: async (addresses) => {
      const stored = await readPrices({
        chainId: input.chainId,
        tokenAddresses: addresses,
        resolutions: ["hourly"],
        storedOnly: true,
        startAt: new Date(now.getTime() - (HOURLY_HISTORY_HOURS + 1) * HOUR_MS),
      });
      const hours = new Map<string, Set<number>>();
      for (const row of stored) {
        const address = row.tokenAddress.toLowerCase();
        hours.set(address, (hours.get(address) ?? new Set()).add(row.pricedAt.getTime()));
      }
      return hours;
    },
    fetchHourlyPrices: async (request) =>
      (await getHistoricalTokenPricesByAddress(input.chainId, { ...request, interval: "1h" })).data ?? [],
    storePrice: async (row) => {
      await storePrice({
        chainId: input.chainId,
        tokenAddress: row.tokenAddress,
        pricedAt: row.pricedAt,
        priceUsd: row.priceUsd,
        resolution: "hourly",
        confidence: "high",
        metadataJson: { provider: "alchemy", backfill: true },
      });
    },
  });
}
