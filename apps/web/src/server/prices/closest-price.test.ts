import assert from "node:assert/strict";
import { test } from "node:test";

import { closestPrice, closestToLatestEarlier } from "./closest-price";

const point = (iso: string, priceUsd: number) => ({ pricedAt: new Date(iso), priceUsd });
const rows = [point("2026-01-01T00:00:00Z", 1), point("2026-01-02T00:00:00Z", 2), point("2026-01-02T13:00:00Z", 3)];

test("closestPrice picks the nearest price on either side", () => {
  assert.equal(closestPrice(rows, new Date("2026-01-02T12:00:00Z"))?.priceUsd, 3);
  assert.equal(closestPrice(rows, new Date("2026-01-01T10:00:00Z"))?.priceUsd, 1);
});

test("closestPrice returns null when nothing is within the distance", () => {
  assert.equal(closestPrice(rows, new Date("2026-01-03T00:00:00Z"), 60 * 60 * 1000), null);
  assert.equal(closestPrice([], new Date("2026-01-03T00:00:00Z")), null);
});

test("closestToLatestEarlier takes a later price only when it is nearer", () => {
  assert.equal(closestToLatestEarlier(rows, new Date("2026-01-02T12:00:00Z"))?.priceUsd, 3);
  assert.equal(closestToLatestEarlier(rows, new Date("2026-01-01T06:00:00Z"))?.priceUsd, 1);
});

test("closestToLatestEarlier stays unavailable before the first price", () => {
  assert.equal(closestToLatestEarlier(rows, new Date("2025-12-31T23:00:00Z")), null);
});

test("closestToLatestEarlier applies the same rule inside a gap", () => {
  const gap = [point("2026-09-08T00:00:00Z", 8), point("2026-09-11T00:00:00Z", 11)];

  assert.equal(closestToLatestEarlier(gap, new Date("2026-09-09T00:00:00Z"))?.priceUsd, 8);
  assert.equal(closestToLatestEarlier(gap, new Date("2026-09-10T00:00:00Z"))?.priceUsd, 11);
});

test("both readers pick the same price among rows of one instant", () => {
  const at = new Date("2026-01-01T00:00:00.000Z");
  const rows = [{ pricedAt: at, id: "daily" }, { pricedAt: at, id: "spot" }];
  assert.equal(closestPrice(rows, at)?.id, "daily");
  assert.equal(closestToLatestEarlier(rows, at)?.id, "daily");
});
