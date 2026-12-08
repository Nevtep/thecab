/**
 * Every Aero pool and gauge, present and past, from the logs of the LeafVoter
 * `FactoryRegistry` (odd/tasks/aero-fase-2-protocolo-aero.md S13). Workers only.
 *
 * The registry address and its deployment block are the only fixed anchor. Only
 * a registered target factory can record a pool (`TargetCreated`) and only the
 * GaugeManager can record a gauge with its pool (`GaugeRegistered`), so a
 * contract is one only if the logs say so. Neither record is ever removed.
 *
 * The catalog is shared by every wallet: it is persisted and scanned again after
 * 24 hours, or an hour after the last scan when a newer transaction names a
 * contract it lacks, always from the block after the last one read. One process
 * scans at a time and the others wait for its result. A scan or read that fails
 * is thrown: the caller must not treat it as an answer.
 */
import { decodeEventLog, decodeFunctionResult, encodeFunctionData, hexToString, parseAbi, toEventSelector, type Hex } from "viem";

import type { ContractLog, ContractLogRequest, ContractLogResult } from "@/server/history-source/types";
import { listProtocolContracts, lookupProtocolContract } from "@/server/protocols/registry";

/** As in the verified `FactoryRegistry` ABI. */
export const REGISTRY_EVENTS = parseAbi([
  "event TargetCreated(address indexed _target, address indexed _targetFactory)",
  "event GaugeRegistered(address indexed _gauge, address indexed _gaugeFactory, address indexed _target, address _rewards)",
]);
const POOL_ABI = parseAbi(["function POOL_TYPE() view returns (bytes32)"]);
/** What the verified `VolatilePool`, `StablePool` and `CLPool` sources return. */
const POOL_TYPES: Record<string, AeroPoolType> = { V2_VOLATILE: "volatile", V2_STABLE: "stable", CL: "concentrated" };
export const AERO_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
/** Least time between two scans, however many runs name a contract the catalog lacks. */
export const AERO_CATALOG_EARLY_REFRESH_MS = 60 * 60 * 1000;
/** How often a run asks again while another one syncs, and for how long. */
export const AERO_CATALOG_SYNC_POLL_MS = 1_000;
export const AERO_CATALOG_SYNC_WAIT_MS = 120_000;
const READ_CONCURRENCY = 5;

export type BasicPoolType = "volatile" | "stable";
export type AeroPoolType = BasicPoolType | "concentrated";

export type AeroCatalog = {
  /** Every pool; the type is null until a wallet touches it. */
  pools: ReadonlyMap<string, AeroPoolType | null>;
  /** Every gauge and the pool it was registered for. */
  gauges: ReadonlyMap<string, string>;
};

/** What classification may know about Aero contracts. */
export type AeroBasicFacts = {
  catalog: AeroCatalog;
  /** Basic pools the wallet touched. */
  pools: ReadonlyMap<string, BasicPoolType>;
  /** Basic gauges the wallet touched and the pool each one stakes. */
  gauges: ReadonlyMap<string, string>;
};

export const NO_AERO_CATALOG: AeroCatalog = { pools: new Map(), gauges: new Map() };
export const NO_AERO_BASIC_FACTS: AeroBasicFacts = { catalog: NO_AERO_CATALOG, pools: new Map(), gauges: new Map() };

export type AeroCatalogRecords = {
  pools: Array<{ pool: string; targetFactory: string; blockNumber: bigint }>;
  gauges: Array<{ gauge: string; pool: string; gaugeFactory: string; blockNumber: bigint }>;
};

export type AeroCatalogSync = { lastSyncedBlock: bigint; syncedAt: Date };

export type AeroCatalogStore = {
  /**
   * Runs `work` while holding the chain's sync lock, shared by every process; its
   * writes take effect together, or not at all when it throws. Null, without
   * running it, when another process holds the lock.
   */
  trySync<T>(chainId: number, work: (locked: AeroCatalogSyncStore) => Promise<T>): Promise<{ value: T } | null>;
  readSync(chainId: number): Promise<AeroCatalogSync | null>;
  readCatalog(chainId: number): Promise<AeroCatalog>;
  /** Appends the records and only then moves the cursor, never backwards. */
  save(chainId: number, records: AeroCatalogRecords, sync: AeroCatalogSync): Promise<void>;
  savePoolType(chainId: number, pool: string, type: AeroPoolType): Promise<void>;
};

export type AeroCatalogSyncStore = Pick<AeroCatalogStore, "readSync" | "readCatalog" | "save">;

export type AeroCatalogSource = {
  store: AeroCatalogStore;
  findLogs: (request: ContractLogRequest) => Promise<ContractLogResult>;
  sleep?: (ms: number) => Promise<void>;
};

export type EthCall = (chainId: number, to: string, data: Hex) => Promise<Hex>;

/** The registry of a chain; null where there is no Aero. */
export function aeroFactoryRegistry(chainId: number) {
  return listProtocolContracts({ chainId, role: "factory_registry" })[0] ?? null;
}

export function decodeRegistryLogs(logs: ContractLog[]): AeroCatalogRecords {
  const records: AeroCatalogRecords = { pools: [], gauges: [] };
  for (const log of logs) {
    const event = decodeEventLog({ abi: REGISTRY_EVENTS, topics: log.topics as [Hex, ...Hex[]], data: log.data as Hex });
    const lower = (value: string) => value.toLowerCase();
    if (event.eventName === "TargetCreated") {
      records.pools.push({ pool: lower(event.args._target), targetFactory: lower(event.args._targetFactory), blockNumber: log.blockNumber });
    } else {
      records.gauges.push({
        gauge: lower(event.args._gauge), pool: lower(event.args._target), gaugeFactory: lower(event.args._gaugeFactory),
        blockNumber: log.blockNumber,
      });
    }
  }
  return records;
}

/** A contract a transaction needs recognized, and the block of that transaction. */
export type AeroReference = { address: string; blockNumber: bigint | null };

/**
 * Whether a stored catalog can be used without scanning the registry again. It
 * cannot after 24 hours. Before that, it cannot once an hour has passed and a
 * transaction after the last synced block names a contract that neither the
 * catalog nor the protocol registry knows.
 */
export function isAeroCatalogFresh(
  sync: AeroCatalogSync | null,
  now: Date,
  run?: { chainId: number; catalog: AeroCatalog; references: AeroReference[] },
) {
  if (!sync) return false;
  const age = now.getTime() - sync.syncedAt.getTime();
  if (age >= AERO_CATALOG_TTL_MS) return false;
  if (!run || age < AERO_CATALOG_EARLY_REFRESH_MS) return true;
  return !run.references.some(({ address, blockNumber }) => {
    const contract = address.toLowerCase();
    return blockNumber !== null && blockNumber > sync.lastSyncedBlock
      && !run.catalog.gauges.has(contract) && !run.catalog.pools.has(contract)
      && !lookupProtocolContract(run.chainId, contract);
  });
}

export async function loadAeroCatalog(
  input: AeroCatalogSource & { chainId: number; references?: AeroReference[]; now?: () => Date },
): Promise<AeroCatalog> {
  const { chainId } = input;
  const registry = aeroFactoryRegistry(chainId);
  if (!registry) return NO_AERO_CATALOG;
  const clock = input.now ?? (() => new Date());
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  /** The stored catalog when it serves this run, and the sync state it was judged on. */
  const stored = async (store: AeroCatalogSyncStore) => {
    const now = clock();
    const sync = await store.readSync(chainId);
    // An expired catalog is not even read.
    if (isAeroCatalogFresh(sync, now)) {
      const catalog = await store.readCatalog(chainId);
      if (isAeroCatalogFresh(sync, now, { chainId, catalog, references: input.references ?? [] })) {
        return { catalog, sync, now };
      }
    }
    return { catalog: null, sync, now };
  };

  const scan = async (store: AeroCatalogSyncStore) => {
    // Another process may have synced between the first read and the lock.
    const { catalog, sync, now } = await stored(store);
    if (catalog) return catalog;
    const result = await input.findLogs({
      chainId,
      address: registry.address,
      topic0s: REGISTRY_EVENTS.map((event) => toEventSelector(event)),
      // The registry entry's first block is its deployment block.
      fromBlock: sync ? sync.lastSyncedBlock + 1n : BigInt(registry.firstObservedBlock!),
    });
    const records = decodeRegistryLogs(result.logs);
    // The registry has pools, so a first scan without any is a broken answer.
    if (!sync && records.pools.length === 0) throw new Error("AERO_CATALOG_EMPTY");
    await store.save(chainId, records, { lastSyncedBlock: result.scannedToBlock, syncedAt: now });
    return store.readCatalog(chainId);
  };

  for (let waits = 0; ; waits += 1) {
    const current = await stored(input.store);
    if (current.catalog) return current.catalog;
    const synced = await input.store.trySync(chainId, scan);
    if (synced) return synced.value;
    if (waits >= AERO_CATALOG_SYNC_WAIT_MS / AERO_CATALOG_SYNC_POLL_MS) throw new Error("AERO_CATALOG_SYNC_BUSY");
    await sleep(AERO_CATALOG_SYNC_POLL_MS);
  }
}

/**
 * The basic pools and gauges among the contracts the wallet touched. A pool's own
 * `POOL_TYPE()` says what it is; it never changes, so it is read once and stored.
 */
export async function resolveAeroFacts(input: {
  chainId: number;
  catalog: AeroCatalog;
  touched: Iterable<string>;
  ethCall: EthCall;
  store: AeroCatalogStore;
}): Promise<AeroBasicFacts> {
  const touched = [...new Set([...input.touched].map((address) => address.toLowerCase()))];
  const poolOf = (address: string) => input.catalog.gauges.get(address) ?? (input.catalog.pools.has(address) ? address : null);
  const wanted = [...new Set(touched.flatMap((address) => poolOf(address) ?? []))];
  const types = new Map<string, AeroPoolType>();
  const read = async (pool: string) => {
    let type = input.catalog.pools.get(pool) ?? null;
    if (!type) {
      const data = encodeFunctionData({ abi: POOL_ABI, functionName: "POOL_TYPE" });
      const answer = decodeFunctionResult({ abi: POOL_ABI, functionName: "POOL_TYPE", data: await input.ethCall(input.chainId, pool, data) });
      type = POOL_TYPES[hexToString(answer, { size: 32 })] ?? null;
      if (type) await input.store.savePoolType(input.chainId, pool, type);
    }
    if (type) types.set(pool, type);
  };
  for (let offset = 0; offset < wanted.length; offset += READ_CONCURRENCY) {
    await Promise.all(wanted.slice(offset, offset + READ_CONCURRENCY).map(read));
  }

  const pools = new Map<string, BasicPoolType>();
  for (const [pool, type] of types) if (type !== "concentrated") pools.set(pool, type);
  const gauges = new Map<string, string>();
  for (const address of touched) {
    const pool = input.catalog.gauges.get(address);
    if (pool && pools.has(pool)) gauges.set(address, pool);
  }
  return { catalog: input.catalog, pools, gauges };
}
