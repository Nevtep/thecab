import assert from "node:assert/strict";
import test from "node:test";

import { backfillDailyPrices, priceUnknownTokens, tokensToBackfill } from "@/server/analysis/backfill-daily-prices";

test("backfillDailyPrices requests only the missing span and stores only the missing days", async () => {
  const requests: Array<{ address: string; startTime: string; endTime: string }> = [];
  const stored: string[] = [];

  const result = await backfillDailyPrices({
    tokenAddresses: ["0xAAA"],
    startDayUtc: "2026-07-01",
    endDayUtc: "2026-07-05",
    readPricedDays: async () => new Map([["0xaaa", new Set(["2026-07-01", "2026-07-03", "2026-07-05"])]]),
    fetchDailyPrices: async (request) => {
      requests.push(request);
      return ["2026-07-02", "2026-07-03", "2026-07-04"].map((day) => ({ timestamp: `${day}T00:00:00Z`, value: "10" }));
    },
    storeMiss: async () => {},
    storePrice: async (row) => {
      stored.push(row.pricedAt.toISOString().slice(0, 10));
    },
  });

  assert.deepEqual(requests, [{ address: "0xaaa", startTime: "2026-07-02T00:00:00.000Z", endTime: "2026-07-04T23:59:59.999Z" }]);
  assert.deepEqual(stored, ["2026-07-02", "2026-07-04"]);
  assert.deepEqual(result, { storedCount: 2, failedTokenAddresses: [] });
});

test("backfillDailyPrices splits long spans and reports a failing token without stopping the others", async () => {
  const spans: string[] = [];

  const result = await backfillDailyPrices({
    tokenAddresses: ["0xbad", "0xgood"],
    startDayUtc: "2025-01-01",
    endDayUtc: "2026-06-30",
    readPricedDays: async () => new Map(),
    fetchDailyPrices: async (request) => {
      if (request.address === "0xbad") throw new Error("provider down");
      spans.push(`${request.startTime.slice(0, 10)}..${request.endTime.slice(0, 10)}`);
      return [];
    },
    storeMiss: async () => {},
    storePrice: async () => {},
  });

  assert.deepEqual(spans, ["2025-01-01..2025-12-26", "2025-12-27..2026-06-30"]);
  assert.deepEqual(result.failedTokenAddresses, ["0xbad"]);
});

test("priceUnknownTokens asks the current price only for tokens never priced and keeps the ones the provider knows", async () => {
  const asked: string[][] = [];
  const stored: string[] = [];

  const result = await priceUnknownTokens({
    tokenAddresses: ["0xAAA", "0xBBB", "0xCCC", "0xaaa"],
    readPricedTokenAddresses: async () => new Set(["0xaaa"]),
    fetchCurrentPrices: async (addresses) => {
      asked.push(addresses);
      return [
        { address: "0xBBB", prices: [{ currency: "usd", value: "2" }] },
        { address: "0xccc", prices: [] },
      ];
    },
    storePrice: async (row) => {
      stored.push(`${row.tokenAddress}:${row.priceUsd}`);
    },
  });

  assert.deepEqual(asked, [["0xbbb", "0xccc"]]);
  assert.deepEqual(stored, ["0xbbb:2"]);
  assert.deepEqual(result, ["0xaaa", "0xbbb"]);
});

test("priceUnknownTokens keeps the already priced tokens when the provider fails", async () => {
  const result = await priceUnknownTokens({
    tokenAddresses: ["0xaaa", "0xbbb"],
    readPricedTokenAddresses: async () => new Set(["0xaaa"]),
    fetchCurrentPrices: async () => {
      throw new Error("provider down");
    },
    storePrice: async () => assert.fail("nothing to store"),
  });

  assert.deepEqual(result, ["0xaaa"]);
});

test("backfillDailyPrices records the days the provider has no price for", async () => {
  const misses: string[] = [];

  await backfillDailyPrices({
    tokenAddresses: ["0xaaa", "0xbbb"],
    startDayUtc: "2026-07-01",
    endDayUtc: "2026-07-03",
    readPricedDays: async () => new Map(),
    fetchDailyPrices: async ({ address }) => {
      if (address === "0xbbb") throw new Error("rate limited");
      return [{ timestamp: "2026-07-02T00:00:00Z", value: "10" }];
    },
    storePrice: async () => {},
    storeMiss: async (row) => {
      misses.push(`${row.tokenAddress}:${row.pricedAt.toISOString().slice(0, 10)}:${row.reason}`);
    },
  });

  assert.deepEqual(misses, [
    "0xaaa:2026-07-01:provider_has_no_price",
    "0xaaa:2026-07-03:provider_has_no_price",
    "0xbbb:2026-07-01:request_failed",
    "0xbbb:2026-07-02:request_failed",
    "0xbbb:2026-07-03:request_failed",
  ]);
});

test("tokensToBackfill asks the history of every held token until the provider answers it has none", () => {
  const result = tokensToBackfill({
    heldTokenAddresses: ["0xAAA", "0xbbb", "0xccc"],
    pricedTokenAddresses: ["0xaaa"],
    answeredWithoutPriceAddresses: ["0xccc", "0xaaa"],
  });

  assert.deepEqual(result, ["0xaaa", "0xbbb"]);
});

test("a second backfill over the same days asks the provider nothing", async () => {
  const settled = new Map<string, Set<string>>();
  let requestCount = 0;
  const settle = async (row: { tokenAddress: string; pricedAt: Date }) => {
    const days = settled.get(row.tokenAddress) ?? new Set<string>();
    settled.set(row.tokenAddress, days.add(row.pricedAt.toISOString().slice(0, 10)));
  };
  const run = () =>
    backfillDailyPrices({
      tokenAddresses: ["0xaaa"],
      startDayUtc: "2026-07-01",
      endDayUtc: "2026-07-03",
      readPricedDays: async () => settled,
      fetchDailyPrices: async () => {
        requestCount += 1;
        // The provider has no price for the first and last day.
        return [{ timestamp: "2026-07-02T00:00:00Z", value: "10" }];
      },
      storePrice: settle,
      storeMiss: settle,
    });

  await run();
  await run();

  assert.equal(requestCount, 1);
});
