/**
 * Fills the days without a daily price, so history is valued with the price of
 * each day. Workers only: request paths read the stored prices.
 */

const MAX_DAYS_PER_REQUEST = 360;
const DAY_MS = 24 * 60 * 60 * 1000;

type PricePoint = { timestamp: string; value: string };

const dayOf = (timeMs: number) => new Date(timeMs).toISOString().slice(0, 10);
const startOfDay = (dayUtc: string) => Date.parse(`${dayUtc}T00:00:00.000Z`);

export async function backfillDailyPrices(input: {
  tokenAddresses: string[];
  startDayUtc: string;
  endDayUtc: string;
  readPricedDays: (tokenAddresses: string[]) => Promise<Map<string, Set<string>>>;
  fetchDailyPrices: (request: { address: string; startTime: string; endTime: string }) => Promise<PricePoint[]>;
  storePrice: (row: { tokenAddress: string; pricedAt: Date; priceUsd: string }) => Promise<void>;
}) {
  const tokenAddresses = [...new Set(input.tokenAddresses.map((address) => address.toLowerCase()))];
  const pricedDays = await input.readPricedDays(tokenAddresses);
  const days: string[] = [];
  for (let time = startOfDay(input.startDayUtc); time <= startOfDay(input.endDayUtc); time += DAY_MS) {
    days.push(dayOf(time));
  }

  let storedCount = 0;
  const failedTokenAddresses: string[] = [];

  for (const address of tokenAddresses) {
    const missing = new Set(days.filter((day) => !pricedDays.get(address)?.has(day)));
    if (missing.size === 0) continue;

    const missingDays = [...missing];
    const lastMissing = startOfDay(missingDays[missingDays.length - 1]!);
    try {
      for (let from = startOfDay(missingDays[0]!); from <= lastMissing; from += MAX_DAYS_PER_REQUEST * DAY_MS) {
        const to = Math.min(from + (MAX_DAYS_PER_REQUEST - 1) * DAY_MS, lastMissing);
        const points = await input.fetchDailyPrices({
          address,
          startTime: new Date(from).toISOString(),
          endTime: new Date(to + DAY_MS - 1).toISOString(),
        });
        for (const point of points) {
          const pricedAt = new Date(point.timestamp);
          const price = Number(point.value);
          if (!Number.isFinite(price) || price <= 0 || !missing.delete(dayOf(pricedAt.getTime()))) continue;
          await input.storePrice({ tokenAddress: address, pricedAt, priceUsd: point.value });
          storedCount += 1;
        }
      }
    } catch {
      failedTokenAddresses.push(address);
    }
  }

  return { storedCount, failedTokenAddresses };
}
