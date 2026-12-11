import assert from "node:assert/strict";
import test from "node:test";

import { backfillHourlyPrices, openConcentratedDepositTokens } from "./backfill-hourly-prices";

const HOUR = 3_600_000;
const NOW = new Date(Date.UTC(2026, 11, 11, 10, 25));
const LAST = Date.UTC(2026, 11, 11, 10);

test("asks only the missing hours of the window and stores the on-the-hour prices it gets", async () => {
  const requests: Array<{ address: string; startTime: string; endTime: string }> = [];
  const stored: Array<{ tokenAddress: string; pricedAt: Date; priceUsd: string }> = [];
  const result = await backfillHourlyPrices({
    tokenAddresses: ["0xAA", "0xbb"],
    now: NOW,
    hours: 3,
    // 0xaa has every hour already; 0xbb misses the two latest.
    readPricedHours: async () => new Map([
      ["0xaa", new Set([LAST - 3 * HOUR, LAST - 2 * HOUR, LAST - HOUR, LAST])],
      ["0xbb", new Set([LAST - 3 * HOUR, LAST - 2 * HOUR])],
    ]),
    fetchHourlyPrices: async (request) => {
      requests.push(request);
      return [
        { timestamp: new Date(LAST - HOUR).toISOString(), value: "10" },
        { timestamp: new Date(LAST - HOUR + 60_000).toISOString(), value: "11" },
        { timestamp: new Date(LAST).toISOString(), value: "12" },
      ];
    },
    storePrice: async (row) => {
      stored.push(row);
    },
  });
  assert.deepEqual(requests, [{ address: "0xbb", startTime: new Date(LAST - HOUR).toISOString(), endTime: new Date(LAST).toISOString() }]);
  assert.deepEqual(stored.map((row) => [row.tokenAddress, row.pricedAt.getTime(), row.priceUsd]), [
    ["0xbb", LAST - HOUR, "10"],
    ["0xbb", LAST, "12"],
  ]);
  assert.deepEqual(result, { storedCount: 2, failedTokenAddresses: [] });
});

test("a provider failure is reported per token and does not stop the others", async () => {
  const result = await backfillHourlyPrices({
    tokenAddresses: ["0xaa", "0xbb"],
    now: NOW,
    hours: 1,
    readPricedHours: async () => new Map(),
    fetchHourlyPrices: async (request) => {
      if (request.address === "0xaa") throw new Error("down");
      return [{ timestamp: new Date(LAST).toISOString(), value: "5" }];
    },
    storePrice: async () => undefined,
  });
  assert.deepEqual(result, { storedCount: 1, failedTokenAddresses: ["0xaa"] });
});

test("only open concentrated deposits contribute their two tokens", () => {
  const tokens = openConcentratedDepositTokens([
    { poolKind: "cl", status: "open_out_of_range", token0Address: "0xA", token1Address: "0xB" },
    { poolKind: "cl", status: "open_active", token0Address: "0xb", token1Address: "0xC" },
    { poolKind: "cl", status: "closed", token0Address: "0xD", token1Address: "0xE" },
    { poolKind: "basic_volatile", status: "open_active", token0Address: "0xF", token1Address: "0x1" },
    { poolKind: "cl", status: "open_active", token0Address: null, token1Address: "0x2" },
  ]);
  assert.deepEqual(tokens, ["0xa", "0xb", "0xc"]);
});
