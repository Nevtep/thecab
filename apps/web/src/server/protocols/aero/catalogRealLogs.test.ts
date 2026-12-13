import assert from "node:assert/strict";
import test from "node:test";

import { memoryCatalogStore } from "./basicPoolChain";
import { decodeRegistryLogs, loadAeroCatalog } from "./catalog";
import { realRegistryLogs } from "./registryFixture";

const AERO_USDC_POOL = "0xf634058dc94e6bf8e828e27621320c423bc8b18e";
const AERO_USDC_GAUGE = "0xd424ba8ca9d4e278753de76651a0095451e65cd1";
const VOTED_POOL = "0xd0acf293547457fb4fe9ee32ca93e89497626816";
const VOTED_GAUGE = "0x4a3b6a77b545584d870d4a6de446aac4610c60d5";

test("real FactoryRegistry logs decode into each pool and the pool of each gauge", () => {
  const records = decodeRegistryLogs(realRegistryLogs());
  assert.deepEqual(records.pools.map((item) => [item.pool, item.blockNumber]), [
    [AERO_USDC_POOL, 52884700n],
    [VOTED_POOL, 52885484n],
  ]);
  assert.deepEqual(records.gauges.map((item) => [item.gauge, item.pool]), [
    [AERO_USDC_GAUGE, AERO_USDC_POOL],
    [VOTED_GAUGE, VOTED_POOL],
  ]);
});

test("a catalog loaded from real registry logs names each gauge by its pool", async () => {
  const memory = memoryCatalogStore();
  const catalog = await loadAeroCatalog({
    chainId: 8453,
    store: memory.store,
    findLogs: async () => ({ logs: realRegistryLogs(), scannedToBlock: 52913493n }),
    now: () => new Date("2026-12-11T00:00:00.000Z"),
  });
  assert.equal(catalog.gauges.get(AERO_USDC_GAUGE), AERO_USDC_POOL);
  assert.equal(catalog.gauges.get(VOTED_GAUGE), VOTED_POOL);
  assert.deepEqual([...catalog.pools.keys()], [AERO_USDC_POOL, VOTED_POOL]);
});
