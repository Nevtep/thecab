import assert from "node:assert/strict";
import test, { mock } from "node:test";

const historicalCalls: unknown[] = [];

mock.module("@/server/providers/alchemy", {
  namedExports: {
    getCurrentTokenPricesByAddress: async () => ({ data: [] }),
    getHistoricalTokenPricesByAddress: async (...call: unknown[]) => { historicalCalls.push(call); return { data: [] }; },
    alchemyRpc: async () => null,
    getAlchemyCoverageReason: () => null,
  },
});
mock.module("@/server/prices/price-store", {
  namedExports: {
    readPrices: async () => [
      { tokenAddress: "0xaa", pricedAt: new Date("2026-03-01T00:00:00.000Z"), priceUsd: "5", resolution: "daily", confidence: "high" },
    ],
    storePrice: async () => {},
    findStoredPriceNear: async () => null,
    readPricedTokenAddresses: async () => new Set<string>(),
  },
});

test("a chart request values history from stored prices and never asks the provider", async () => {
  const { hydrateHistoricalPriceLookup } = await import("./getRecentOverview");
  const historicalPriceLookup = new Map<string, Map<string, number>>();

  const missing = await hydrateHistoricalPriceLookup({
    chainId: 8453,
    bucketTimestamps: ["2026-03-01T00:00:00.000Z", "2026-03-02T00:00:00.000Z"],
    granularity: "day",
    addresses: ["0xAA", "0xbb"],
    historicalPriceLookup,
    latestHistoricalPriceLookup: new Map(),
  });

  assert.equal(historicalCalls.length, 0);
  assert.equal(missing, true);
  assert.deepEqual([...historicalPriceLookup.keys()], ["0xaa"]);
});
