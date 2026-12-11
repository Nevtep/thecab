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
