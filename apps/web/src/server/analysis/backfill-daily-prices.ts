/**
 * Fills the days without a daily price, so history is valued with the price of
 * each day, and records the days that could not be obtained. Workers only:
 * request paths read the stored prices.
 */

const MAX_DAYS_PER_REQUEST = 360;
const DAY_MS = 24 * 60 * 60 * 1000;

type PricePoint = { timestamp: string; value: string };

/** Only a day the provider does not have is not asked again; a failed request is. */
export type PriceMissReason = "provider_has_no_price" | "request_failed";

const dayOf = (timeMs: number) => new Date(timeMs).toISOString().slice(0, 10);
const startOfDay = (dayUtc: string) => Date.parse(`${dayUtc}T00:00:00.000Z`);

/**
 * Returns the tokens the provider can price. Tokens never priced before are asked
 * their current price once, so their history does not depend on a screen being opened.
 */
export async function priceUnknownTokens(input: {
  tokenAddresses: string[];
  readPricedTokenAddresses: (tokenAddresses: string[]) => Promise<Set<string>>;
  fetchCurrentPrices: (
    tokenAddresses: string[],
  ) => Promise<Array<{ address: string; prices?: Array<{ currency: string; value: string; lastUpdatedAt?: string }> }>>;
  storePrice: (row: { tokenAddress: string; pricedAt: Date; priceUsd: string }) => Promise<void>;
}) {
  const tokenAddresses = [...new Set(input.tokenAddresses.map((address) => address.toLowerCase()))];
  const priced = new Set(await input.readPricedTokenAddresses(tokenAddresses));
  const unknown = tokenAddresses.filter((address) => !priced.has(address));
  if (unknown.length === 0) return [...priced];

  try {
    for (const item of await input.fetchCurrentPrices(unknown)) {
      const usd = item.prices?.find((price) => price.currency === "usd");
      const price = Number(usd?.value);
      if (!usd || !Number.isFinite(price) || price <= 0) continue;
      const tokenAddress = item.address.toLowerCase();
      const pricedAt = usd.lastUpdatedAt ? new Date(usd.lastUpdatedAt) : new Date();
      await input.storePrice({ tokenAddress, pricedAt, priceUsd: usd.value });
      priced.add(tokenAddress);
    }
  } catch {
    // History only: the tokens left unknown are asked again on the next analysis.
  }

  return [...priced];
}

/**
 * Every held token gets its history asked. One the provider already answered it
 * cannot price is left out until it gets a current price.
 */
export function tokensToBackfill(input: {
  heldTokenAddresses: string[];
  pricedTokenAddresses: string[];
  answeredWithoutPriceAddresses: string[];
}) {
  const priced = new Set(input.pricedTokenAddresses.map((address) => address.toLowerCase()));
  const without = new Set(input.answeredWithoutPriceAddresses.map((address) => address.toLowerCase()));
  return [...new Set(input.heldTokenAddresses.map((address) => address.toLowerCase()))]
    .filter((address) => priced.has(address) || !without.has(address));
}

export async function backfillDailyPrices(input: {
  tokenAddresses: string[];
  startDayUtc: string;
  endDayUtc: string;
  readPricedDays: (tokenAddresses: string[]) => Promise<Map<string, Set<string>>>;
  fetchDailyPrices: (request: { address: string; startTime: string; endTime: string }) => Promise<PricePoint[]>;
  storePrice: (row: { tokenAddress: string; pricedAt: Date; priceUsd: string }) => Promise<void>;
  storeMiss: (row: { tokenAddress: string; pricedAt: Date; reason: PriceMissReason }) => Promise<void>;
}) {
  const tokenAddresses = [...new Set(input.tokenAddresses.map((address) => address.toLowerCase()))];
  const pricedDays = await input.readPricedDays(tokenAddresses);
  const days: string[] = [];
  for (let time = startOfDay(input.startDayUtc); time <= startOfDay(input.endDayUtc); time += DAY_MS) {
    days.push(dayOf(time));
  }

  let storedCount = 0;
  const failedTokenAddresses: string[] = [];

  const recordMisses = async (tokenAddress: string, missing: Set<string>, reason: PriceMissReason, untilMs: number) => {
    for (const day of [...missing]) {
      if (startOfDay(day) > untilMs) continue;
      await input.storeMiss({ tokenAddress, pricedAt: new Date(startOfDay(day)), reason });
      missing.delete(day);
    }
  };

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
        // The provider answered: what it left out of this span it does not have.
        await recordMisses(address, missing, "provider_has_no_price", to);
      }
    } catch {
      failedTokenAddresses.push(address);
      await recordMisses(address, missing, "request_failed", lastMissing);
    }
  }

  return { storedCount, failedTokenAddresses };
}
