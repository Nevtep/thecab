import assert from "node:assert/strict";
import { test } from "node:test";

import { buildCachedBucketSeries } from "./getRecentOverview";

const days = Array.from({ length: 5 }, (_, index) => `2026-03-0${index + 1}T00:00:00.000Z`);
const row = (day: number, priceUsd: string, resolution: string) =>
  ({ pricedAt: new Date(`2026-03-0${day}T00:00:00.000Z`), priceUsd, resolution });
const build = (rows: ReturnType<typeof row>[]) =>
  buildCachedBucketSeries({ rows, bucketTimestamps: days, granularity: "day", cacheResolution: "daily" });

test("an isolated price of another resolution is not a series for the range", () => {
  assert.equal(build([row(3, "7", "spot")]), null);
  assert.equal(build([]), null);
});

test("with a series of the range resolution, other prices add to it", () => {
  const series = build([row(4, "9", "spot"), row(2, "5", "daily")]);

  assert.deepEqual(days.map((day) => series?.priceSeriesByBucket.get(day)), [5, 5, 9, 9, 9]);
  assert.equal(series?.latestHistoricalPoint.priceUsd, 9);
});

test("an asset is worth nothing before its first price", () => {
  const series = build([row(4, "9", "daily")]);

  assert.deepEqual(days.map((day) => series?.priceSeriesByBucket.get(day)), [0, 0, 9, 9, 9]);
});
