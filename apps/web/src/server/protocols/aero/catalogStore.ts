/**
 * The Aero catalog in `engine_v2_protocol_known_addresses`, which is keyed by
 * chain and shared by every wallet. Its rows use address kinds of their own, so
 * no other reader of the table takes them for something else.
 */
import { and, eq, inArray, sql } from "drizzle-orm";

import { getDb } from "@/server/db/client";
import { engineV2ProtocolKnownAddresses as known } from "@/server/db/schema";

import { aeroFactoryRegistry, type AeroCatalogStore, type AeroCatalogSyncStore, type AeroPoolType } from "./catalog";

const POOL_KIND = "aero_registry_pool";
const GAUGE_KIND = "aero_registry_gauge";
const SYNC_KIND = "aero_registry_sync";
const INSERT_BATCH = 500;

function row(chainId: number, address: string, addressKind: string, metadataJson: Record<string, unknown>) {
  return { chainId, address, protocol: "aero", addressKind, sourceProvider: "factory-registry-logs", metadataJson };
}

const ofKinds = (chainId: number, kinds: string[]) => and(eq(known.chainId, chainId), inArray(known.addressKind, kinds));

/** The first key of the catalog's advisory lock ("Aero"); the second is the chain. */
const SYNC_LOCK_KEY = 0x4165726f;

type Database = Pick<ReturnType<typeof getDb>, "select" | "insert">;

/** The sync reads and writes, on the pool or on the transaction that holds the lock. */
function syncStore(database: () => Database): AeroCatalogSyncStore {
  return {
    async readSync(chainId) {
      const [state] = await database().select().from(known).where(ofKinds(chainId, [SYNC_KIND]));
      if (!state) return null;
      const { lastSyncedBlock, syncedAt } = state.metadataJson as { lastSyncedBlock: string; syncedAt: string };
      return { lastSyncedBlock: BigInt(lastSyncedBlock), syncedAt: new Date(syncedAt) };
    },

    async readCatalog(chainId) {
      const pools = new Map<string, AeroPoolType | null>();
      const gauges = new Map<string, string>();
      for (const item of await database().select().from(known).where(ofKinds(chainId, [POOL_KIND, GAUGE_KIND]))) {
        const metadata = item.metadataJson as { poolType?: AeroPoolType; pool?: string };
        if (item.addressKind === POOL_KIND) pools.set(item.address, metadata.poolType ?? null);
        else gauges.set(item.address, metadata.pool!);
      }
      return { pools, gauges };
    },

    // Rows are only ever added, and the cursor that makes them count is written
    // after all of them.
    async save(chainId, records, sync) {
      const db = database();
      const rows = [
        ...records.pools.map((item) => row(chainId, item.pool, POOL_KIND, {
          targetFactory: item.targetFactory, blockNumber: item.blockNumber.toString(),
        })),
        ...records.gauges.map((item) => row(chainId, item.gauge, GAUGE_KIND, {
          pool: item.pool, gaugeFactory: item.gaugeFactory, blockNumber: item.blockNumber.toString(),
        })),
      ];
      for (let offset = 0; offset < rows.length; offset += INSERT_BATCH) {
        await db.insert(known).values(rows.slice(offset, offset + INSERT_BATCH)).onConflictDoNothing();
      }
      const state = { lastSyncedBlock: sync.lastSyncedBlock.toString(), syncedAt: sync.syncedAt.toISOString() };
      await db.insert(known).values(row(chainId, aeroFactoryRegistry(chainId)!.address, SYNC_KIND, state)).onConflictDoUpdate({
        target: [known.chainId, known.address, known.addressKind],
        set: { metadataJson: state, updatedAt: sync.syncedAt },
        // The cursor never moves back.
        setWhere: sql`(${known.metadataJson} ->> 'lastSyncedBlock')::bigint <= ${state.lastSyncedBlock}`,
      });
    },
  };
}

export const aeroCatalogDbStore: AeroCatalogStore = {
  ...syncStore(getDb),

  // A transaction-scoped lock is released with the transaction, so it cannot leak
  // behind a transaction pooler. It is only tried: a run that does not get it ends
  // its transaction at once and holds no connection while it waits. The holder
  // reads and writes on its own transaction, so it never needs a second one.
  trySync(chainId, work) {
    return getDb().transaction(async (tx) => {
      const { rows } = await tx.execute(sql`select pg_try_advisory_xact_lock(${SYNC_LOCK_KEY}, ${chainId}) as locked`);
      if (!rows[0]?.locked) return null;
      return { value: await work(syncStore(() => tx)) };
    });
  },

  async savePoolType(chainId, pool, type) {
    await getDb().update(known)
      .set({ metadataJson: sql`${known.metadataJson} || ${JSON.stringify({ poolType: type })}::jsonb`, updatedAt: new Date() })
      .where(and(ofKinds(chainId, [POOL_KIND]), eq(known.address, pool)));
  },
};
