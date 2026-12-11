import assert from "node:assert/strict";
import test from "node:test";

import { readCurrentTokenPrices } from "./assetPrices";
import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";

const VOL = "0x00000000000000000000000000000000000000aa";
const STABLE = "0x00000000000000000000000000000000000000bb";
const snapshot = { tokenInfo: { [VOL]: { decimals: 18, price: { usd: 2000, lastUpdatedAt: null } }, [STABLE]: { decimals: 6, price: null } } } as unknown as LiveSnapshot;
const ok = (status: "ok" | "stale" = "ok"): LiveSnapshotResult => status === "ok"
  ? { status: "ok", source: "live", snapshot, ageSeconds: 1 }
  : { status: "stale", source: "last_good", snapshot, ageSeconds: 600, error: "rpc" };
const fetcher = (calls: string[][]) => async (_chainId: number, addresses: string[]) => {
  calls.push(addresses);
  return { data: addresses.map((address) => ({ address, prices: [{ currency: "usd", value: "1.01" }] })) };
};

test("prices come from the live read first and the provider only fills what it lacks", async () => {
  const calls: string[][] = [];
  const prices = await readCurrentTokenPrices({ result: ok(), chainId: 8453, tokens: [VOL, STABLE, null, VOL.toUpperCase().replace("0X", "0x")], fetchPrices: fetcher(calls) });
  assert.equal(prices.get(VOL), 2000);
  assert.equal(prices.get(STABLE), 1.01);
  assert.deepEqual(calls, [[STABLE]]);
});

test("a last-good snapshot is not today's price: every token is asked again", async () => {
  const calls: string[][] = [];
  const prices = await readCurrentTokenPrices({ result: ok("stale"), chainId: 8453, tokens: [VOL], fetchPrices: fetcher(calls) });
  assert.equal(prices.get(VOL), 1.01);
  assert.deepEqual(calls, [[VOL]]);
});

test("a provider that fails or knows no price leaves the token without one", async () => {
  const failing = await readCurrentTokenPrices({ result: null, chainId: 8453, tokens: [VOL], fetchPrices: async () => { throw new Error("down"); } });
  assert.equal(failing.size, 0);
  const empty = await readCurrentTokenPrices({ result: null, chainId: 8453, tokens: [VOL], fetchPrices: async () => ({ data: [{ address: VOL, prices: [] }, { address: STABLE, prices: [{ currency: "usd", value: "0" }] }] }) });
  assert.equal(empty.size, 0);
});

test("with no tokens nothing is asked", async () => {
  const calls: string[][] = [];
  await readCurrentTokenPrices({ result: null, chainId: 8453, tokens: [null], fetchPrices: fetcher(calls) });
  assert.deepEqual(calls, []);
});

test("accepted provider quotes are persisted as spot prices at the quote's own time", async () => {
  const stored: Array<Record<string, unknown>> = [];
  const quote = async (_chainId: number, addresses: string[]) => ({
    data: addresses.map((address) => ({ address, prices: [{ currency: "usd", value: "1.01", lastUpdatedAt: "2026-12-11T10:00:00Z" }] })),
  });
  await readCurrentTokenPrices({ result: null, chainId: 8453, tokens: [STABLE], fetchPrices: quote, store: async (input) => { stored.push(input); } });
  assert.deepEqual(stored.map((item) => [item.chainId, item.tokenAddress, item.priceUsd, item.resolution, (item.pricedAt as Date).toISOString()]),
    [[8453, STABLE, "1.01", "spot", "2026-12-11T10:00:00.000Z"]]);
});

test("a quote with no timestamp is used but not persisted, and a failing store never fails the read", async () => {
  const stored: unknown[] = [];
  const untimed = async (_c: number, addresses: string[]) => ({ data: addresses.map((address) => ({ address, prices: [{ currency: "usd", value: "2" }] })) });
  const prices = await readCurrentTokenPrices({ result: null, chainId: 8453, tokens: [VOL], fetchPrices: untimed, store: async (input) => { stored.push(input); } });
  assert.equal(prices.get(VOL), 2);
  assert.deepEqual(stored, []);
  const timed = async (_c: number, addresses: string[]) => ({ data: addresses.map((address) => ({ address, prices: [{ currency: "usd", value: "2", lastUpdatedAt: "2026-12-11T10:00:00Z" }] })) });
  const again = await readCurrentTokenPrices({ result: null, chainId: 8453, tokens: [VOL], fetchPrices: timed, store: async () => { throw new Error("db down"); } });
  assert.equal(again.get(VOL), 2);
});
