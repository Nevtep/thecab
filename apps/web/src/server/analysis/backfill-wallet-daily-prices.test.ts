import assert from "node:assert/strict";
import test, { mock } from "node:test";

const requests: Array<{ address: string; startTime: string }> = [];
const day = (offset: number) => new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

mock.module("@/server/db/client", { namedExports: { getDb: () => assert.fail("no query expected") } });
mock.module("@/server/prices/price-store", {
  namedExports: {
    readPrices: async () => [3, 2].map((offset) => ({ tokenAddress: "0xaaa", pricedAt: new Date(`${day(offset)}T00:00:00Z`) })),
    readDaysWithoutProviderPrice: async () => [],
    readPricedTokenAddresses: async () => new Set<string>(),
    storePrice: async () => {},
  },
});
mock.module("@/server/providers/alchemy", {
  namedExports: {
    getCurrentTokenPricesByAddress: async () => ({ data: [] }),
    getHistoricalTokenPricesByAddress: async (_chainId: number, request: { address: string; startTime: string }) => {
      requests.push({ address: request.address, startTime: request.startTime });
      return { data: [] };
    },
  },
});

test("daily history is requested only from the first day that is not stored", async () => {
  const { backfillTokenDailyPrices } = await import("./backfill-wallet-daily-prices");

  await backfillTokenDailyPrices({ chainId: 8453, tokenAddresses: ["0xaaa"], startDayUtc: day(3) });

  assert.deepEqual(requests, [{ address: "0xaaa", startTime: `${day(1)}T00:00:00.000Z` }]);
});
