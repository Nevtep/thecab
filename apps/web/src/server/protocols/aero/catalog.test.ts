import assert from "node:assert/strict";
import test from "node:test";

import { toEventSelector } from "viem";

import { AERO_USDC_POOL, CL_POOLS, FACTORY_REGISTRY, basicPoolChain, registryLogs, type ChainPool } from "./basicPoolChain";
import {
  AERO_CATALOG_SYNC_POLL_MS, AERO_CATALOG_SYNC_WAIT_MS, decodeRegistryLogs, isAeroCatalogFresh, loadAeroCatalog, resolveAeroFacts,
} from "./catalog";

const NOW = new Date("2026-12-07T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

test("the catalog is read from the registry events of the verified signatures", async () => {
  const chain = basicPoolChain({ pools: [AERO_USDC_POOL, CL_POOLS[0]!] });
  const catalog = await loadAeroCatalog({ chainId: 8453, ...chain.catalog, now: () => NOW });

  assert.deepEqual(chain.scans, [{
    chainId: 8453,
    address: FACTORY_REGISTRY,
    topic0s: [
      toEventSelector("event TargetCreated(address,address)"),
      toEventSelector("event GaugeRegistered(address,address,address,address)"),
    ],
    fromBlock: 52688310n,
  }]);
  assert.deepEqual([...catalog.pools.keys()], [AERO_USDC_POOL.address, CL_POOLS[0]!.address]);
  assert.deepEqual([...catalog.gauges], [
    [AERO_USDC_POOL.gauge, AERO_USDC_POOL.address], [CL_POOLS[0]!.gauge, CL_POOLS[0]!.address],
  ]);
});

test("a log of another event or without its indexed addresses is rejected, never skipped silently", () => {
  const [target] = registryLogs([AERO_USDC_POOL]);
  assert.throws(() => decodeRegistryLogs([{ ...target!, topics: target!.topics.slice(0, 2) }]));
  assert.throws(() => decodeRegistryLogs([{ ...target!, topics: [`0x${"1".repeat(64)}`] }]));
});

test("a synced catalog is usable for 24 hours", () => {
  const sync = { lastSyncedBlock: 1n, syncedAt: NOW };
  assert.equal(isAeroCatalogFresh(null, NOW), false);
  assert.equal(isAeroCatalogFresh(sync, later(23.99)), true);
  assert.equal(isAeroCatalogFresh(sync, later(24)), false);
});

test("within 24 hours no run scans again, and afterwards only newer blocks are read and appended", async () => {
  const added: ChainPool = { ...CL_POOLS[1]!, block: 70_000_050n };
  const pools: ChainPool[] = [AERO_USDC_POOL];
  const chain = basicPoolChain({ pools });
  const load = (now: Date) => loadAeroCatalog({ chainId: 8453, ...chain.catalog, now: () => now });

  await load(NOW);
  for (let wallet = 0; wallet < 3; wallet += 1) await load(later(12));
  assert.equal(chain.scans.length, 1);

  pools.push(added);
  const refreshed = await load(later(25));
  assert.deepEqual(chain.scans.map((scan) => scan.fromBlock), [52688310n, 70_000_001n]);
  assert.deepEqual([...refreshed.pools.keys()], [AERO_USDC_POOL.address, added.address]);
  assert.deepEqual(chain.memory.state.sync, { lastSyncedBlock: 70_000_000n, syncedAt: later(25) });
});

test("a failed or empty first scan saves nothing and is not an answer", async () => {
  const failing = basicPoolChain({ scanDown: true });
  await assert.rejects(loadAeroCatalog({ chainId: 8453, ...failing.catalog }), /HYPERSYNC_UNAVAILABLE/);
  assert.equal(failing.memory.state.sync, null);

  const empty = basicPoolChain({ pools: [] });
  await assert.rejects(loadAeroCatalog({ chainId: 8453, ...empty.catalog }), /AERO_CATALOG_EMPTY/);
  assert.equal(empty.memory.state.sync, null);
});

test("a failed refresh keeps the cursor and does not serve the expired catalog", async () => {
  const chain = basicPoolChain();
  await loadAeroCatalog({ chainId: 8453, ...chain.catalog, now: () => NOW });
  const before = chain.memory.state.sync;

  await assert.rejects(loadAeroCatalog({
    chainId: 8453, store: chain.catalog.store, now: () => later(25),
    findLogs: async () => { throw new Error("HYPERSYNC_UNAVAILABLE"); },
  }), /HYPERSYNC_UNAVAILABLE/);
  assert.deepEqual(chain.memory.state.sync, before);
});

test("the type of a touched pool is read once and then served from the catalog", async () => {
  const chain = basicPoolChain();
  const resolve = async (touched: string[]) => resolveAeroFacts({
    chainId: 8453, catalog: await loadAeroCatalog({ chainId: 8453, ...chain.catalog }), touched,
    ethCall: chain.ethCall, store: chain.catalog.store,
  });
  const clGauge = CL_POOLS[0]!.gauge!;
  const touched = [AERO_USDC_POOL.gauge!, AERO_USDC_POOL.address, clGauge, "0x00000000000000000000000000000000000000aa"];

  const first = await resolve(touched);
  assert.deepEqual([...first.pools], [[AERO_USDC_POOL.address, "volatile"]]);
  assert.deepEqual([...first.gauges], [[AERO_USDC_POOL.gauge, AERO_USDC_POOL.address]]);
  assert.deepEqual(chain.reads, [`${AERO_USDC_POOL.address}:POOL_TYPE`, `${CL_POOLS[0]!.address}:POOL_TYPE`]);

  const second = await resolve(touched);
  assert.deepEqual(second.gauges, first.gauges);
  assert.equal(chain.reads.length, 2);
});

test("a type read that fails is thrown and not remembered", async () => {
  const chain = basicPoolChain({ down: true });
  const catalog = await loadAeroCatalog({ chainId: 8453, ...chain.catalog });
  await assert.rejects(resolveAeroFacts({
    chainId: 8453, catalog, touched: [AERO_USDC_POOL.address], ethCall: chain.ethCall, store: chain.catalog.store,
  }), /RPC_UNAVAILABLE/);
  assert.equal(chain.memory.pools.get(AERO_USDC_POOL.address), null);
});

const CURSOR = 70_000_000n;
const UNKNOWN = "0x00000000000000000000000000000000000000aa";
const METAROUTER = "0x0fef9e88a7b76bcdbf451780c6774fe32965ee98";
const synced = { lastSyncedBlock: CURSOR, syncedAt: NOW };
const known = {
  pools: new Map([[AERO_USDC_POOL.address, null]]),
  gauges: new Map([[AERO_USDC_POOL.gauge!, AERO_USDC_POOL.address]]),
};
const freshFor = (hours: number, address: string, blockNumber: bigint | null) =>
  isAeroCatalogFresh(synced, later(hours), { chainId: 8453, catalog: known, references: [{ address, blockNumber }] });

test("an unknown contract in a newer transaction makes the catalog stale once an hour has passed", () => {
  assert.equal(freshFor(59 / 60, UNKNOWN, CURSOR + 1n), true);
  assert.equal(freshFor(1, UNKNOWN, CURSOR + 1n), false);
});

test("only a transaction after the last synced block can make the catalog stale early", () => {
  assert.equal(freshFor(2, UNKNOWN, CURSOR), true);
  assert.equal(freshFor(2, UNKNOWN, CURSOR - 1n), true);
  assert.equal(freshFor(2, UNKNOWN, null), true);
});

test("a catalog pool or gauge and a registry entry are never a reason to refresh early", () => {
  for (const address of [AERO_USDC_POOL.address, AERO_USDC_POOL.gauge!.toUpperCase().replace("0X", "0x"), METAROUTER]) {
    assert.equal(freshFor(23, address, CURSOR + 1n), true, address);
  }
  assert.equal(isAeroCatalogFresh(synced, later(23), { chainId: 8453, catalog: known, references: [] }), true);
  assert.equal(freshFor(24, AERO_USDC_POOL.address, CURSOR - 1n), false);
});

test("an early refresh reads only after the cursor, and the hour is shared by every run", async () => {
  const added: ChainPool = { ...CL_POOLS[1]!, block: CURSOR + 5n };
  const pools: ChainPool[] = [AERO_USDC_POOL];
  const chain = basicPoolChain({ pools });
  const load = (now: Date, address: string) => loadAeroCatalog({
    chainId: 8453, ...chain.catalog, now: () => now, references: [{ address, blockNumber: CURSOR + 10n }],
  });
  await load(NOW, AERO_USDC_POOL.address);
  pools.push(added);

  assert.equal((await load(later(0.5), added.gauge!)).gauges.has(added.gauge!), false);
  assert.equal(chain.scans.length, 1);

  assert.equal((await load(later(2), added.gauge!)).gauges.has(added.gauge!), true);
  assert.deepEqual(chain.scans.map((scan) => scan.fromBlock), [52688310n, CURSOR + 1n]);
  // Another wallet with another unknown contract, half an hour later: the sync state is shared.
  await load(later(2.5), UNKNOWN);
  assert.equal(chain.scans.length, 2);
});

test("a failed early refresh is thrown and leaves the sync state as it was", async () => {
  const chain = basicPoolChain();
  await loadAeroCatalog({ chainId: 8453, ...chain.catalog, now: () => NOW });
  const before = chain.memory.state.sync;

  await assert.rejects(loadAeroCatalog({
    chainId: 8453, store: chain.catalog.store, now: () => later(2), references: [{ address: UNKNOWN, blockNumber: CURSOR + 1n }],
    findLogs: async () => { throw new Error("HYPERSYNC_UNAVAILABLE"); },
  }), /HYPERSYNC_UNAVAILABLE/);
  assert.deepEqual(chain.memory.state.sync, before);
});

/** A scan that takes a while, so every caller arrives while it is still running. */
function slowSource(chain: ReturnType<typeof basicPoolChain>, failures = 0) {
  let scans = 0;
  let waits = 0;
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    store: chain.catalog.store,
    findLogs: async (request: Parameters<typeof chain.catalog.findLogs>[0]) => {
      scans += 1;
      const fails = scans <= failures;
      for (let i = 0; i < 5; i += 1) await tick();
      if (fails) throw new Error("HYPERSYNC_UNAVAILABLE");
      return chain.catalog.findLogs(request);
    },
    sleep: async () => { waits += 1; await tick(); },
    counts: () => ({ scans, waits }),
  };
}

for (const [label, syncedHoursAgo] of [["cold", null], ["expired", 25], ["early refresh", 2]] as const) {
  test(`${label}: many concurrent callers cause one scan and all get its result`, async () => {
    const pools: ChainPool[] = [AERO_USDC_POOL];
    const chain = basicPoolChain({ pools });
    if (syncedHoursAgo !== null) await loadAeroCatalog({ chainId: 8453, ...chain.catalog, now: () => later(-syncedHoursAgo) });
    pools.push({ ...CL_POOLS[1]!, block: CURSOR + 5n });
    const source = slowSource(chain);
    const references = [{ address: CL_POOLS[1]!.gauge!, blockNumber: CURSOR + 10n }];

    const catalogs = await Promise.all(Array.from({ length: 50 }, () =>
      loadAeroCatalog({ chainId: 8453, ...source, references, now: () => NOW })));

    assert.equal(source.counts().scans, 1);
    assert.equal(catalogs.every((catalog) => catalog.gauges.has(CL_POOLS[1]!.gauge!)), true);
  });
}

test("a failed sync releases the lock, marks nothing fresh, and the next waiter syncs", async () => {
  const chain = basicPoolChain({ pools: [AERO_USDC_POOL] });
  const source = slowSource(chain, 1);

  const [first, ...rest] = await Promise.allSettled(Array.from({ length: 5 }, () =>
    loadAeroCatalog({ chainId: 8453, ...source, now: () => NOW })));

  assert.equal(first!.status, "rejected");
  assert.deepEqual(rest.map((result) => result.status), Array(4).fill("fulfilled"));
  assert.equal(source.counts().scans, 2);
});

test("a caller does not wait for another sync without limit", async () => {
  const chain = basicPoolChain();
  let waits = 0;

  await assert.rejects(loadAeroCatalog({
    chainId: 8453, findLogs: chain.catalog.findLogs, store: { ...chain.catalog.store, trySync: async () => null },
    sleep: async () => { waits += 1; },
  }), /AERO_CATALOG_SYNC_BUSY/);
  assert.equal(waits, AERO_CATALOG_SYNC_WAIT_MS / AERO_CATALOG_SYNC_POLL_MS);
  assert.equal(chain.scans.length, 0);
});
