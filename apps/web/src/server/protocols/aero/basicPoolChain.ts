/**
 * Test support: a SYNTHETIC Aero deployment. It answers the FactoryRegistry log
 * scan with logs encoded from the verified event signatures, keeps the catalog
 * in memory as the database would, and answers pool reads. No log here is a real
 * registry log. The AERO/USDC pool and its gauge are the real addresses read on
 * 2026-12-07; the concentrated gauges are real addresses seen in the fixtures,
 * paired with invented pools.
 */
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, parseAbi, stringToHex, type Hex } from "viem";

import type { ContractLog, ContractLogRequest } from "@/server/history-source/types";

import { REGISTRY_EVENTS, type AeroBasicFacts, type AeroCatalog, type AeroCatalogStore, type AeroCatalogSync, type AeroPoolType } from "./catalog";

const ABI = parseAbi([
  "function POOL_TYPE() view returns (bytes32)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
]);

export const FACTORY_REGISTRY = "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e";
export const VOLATILE_FACTORY = "0x8e6a9fcd1d638cc760ffba397605fe3355de76d2";
export const STABLE_FACTORY = "0x78589e876edcebdce72ee3436ab3c9ad3a7cef2d";
export const CL_FACTORY = "0x9cb220581b91b0c83223012fe69688b92ad07a76";
const GAUGE_FACTORY = "0x9fbcf2df0dc553ce40ef63963bff465b76792b7e";
const REWARDS = "0x00000000000000000000000000000000000000ee";

export type ChainPool = {
  address: string;
  factory: string;
  type: "V2_VOLATILE" | "V2_STABLE" | "CL";
  token0: string;
  token1: string;
  gauge?: string;
  /** Block of its registry logs. */
  block?: bigint;
};

export const AERO_USDC_POOL: ChainPool = {
  address: "0xf634058dc94e6bf8e828e27621320c423bc8b18e",
  factory: VOLATILE_FACTORY,
  type: "V2_VOLATILE",
  token0: "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee",
  token1: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  gauge: "0xd424ba8ca9d4e278753de76651a0095451e65cd1",
};

export const CL_POOLS: ChainPool[] = [
  "0x14018f5afaeca44bb49d5036267d836723b57c91",
  "0x4262b2d1415345b98e656a56c2f12cdbb1118539",
  "0x74a30b3357121a822adb91a539f4b11b5fb7cb3f",
  "0x46a9dca72d78366571be583aa69c1dc16e6889fb",
  "0x5b14d6d194e49330647eb4717010ade1b1b3f8b5",
].map((gauge, index) => ({
  address: `0xc1c1${"0".repeat(35)}${index + 1}`,
  factory: CL_FACTORY,
  type: "CL",
  token0: AERO_USDC_POOL.token0,
  token1: AERO_USDC_POOL.token1,
  gauge,
}));

const FIXTURE_POOLS = [AERO_USDC_POOL, ...CL_POOLS];

export function registryLogs(pools: ChainPool[]): ContractLog[] {
  return pools.flatMap((pool) => {
    const log = (topics: unknown[], data: Hex = "0x") =>
      ({ blockNumber: pool.block ?? 52_950_000n, address: FACTORY_REGISTRY, topics: topics as string[], data });
    return [
      log(encodeEventTopics({
        abi: REGISTRY_EVENTS, eventName: "TargetCreated",
        args: { _target: pool.address as Hex, _targetFactory: pool.factory as Hex },
      })),
      ...(pool.gauge ? [log(encodeEventTopics({
        abi: REGISTRY_EVENTS, eventName: "GaugeRegistered",
        args: { _gauge: pool.gauge as Hex, _gaugeFactory: GAUGE_FACTORY as Hex, _target: pool.address as Hex },
      }), encodeAbiParameters([{ type: "address" }], [REWARDS as Hex]))] : []),
    ];
  });
}

const TYPES: Record<ChainPool["type"], AeroPoolType> = { V2_VOLATILE: "volatile", V2_STABLE: "stable", CL: "concentrated" };

/** The facts a worker would resolve if the wallet had touched every one of these pools. */
export function aeroFacts(pools: ChainPool[] = FIXTURE_POOLS): AeroBasicFacts {
  const basic = pools.filter((pool) => pool.type !== "CL");
  const gauged = (list: ChainPool[]) => new Map(list.flatMap((pool) => (pool.gauge ? [[pool.gauge, pool.address] as const] : [])));
  return {
    catalog: { pools: new Map(pools.map((pool) => [pool.address, TYPES[pool.type]])), gauges: gauged(pools) },
    pools: new Map(basic.map((pool) => [pool.address, TYPES[pool.type] as "volatile" | "stable"])),
    gauges: gauged(basic),
  };
}

export function memoryCatalogStore() {
  const pools = new Map<string, AeroPoolType | null>();
  const gauges = new Map<string, string>();
  const state: { sync: AeroCatalogSync | null } = { sync: null };
  /** Stands for the database lock: one sync per chain at a time. */
  const syncing = new Set<number>();
  const store: AeroCatalogStore = {
    trySync: async (chainId, work) => {
      if (syncing.has(chainId)) return null;
      syncing.add(chainId);
      try {
        return { value: await work(store) };
      } finally {
        syncing.delete(chainId);
      }
    },
    readSync: async () => state.sync,
    readCatalog: async (): Promise<AeroCatalog> => ({ pools: new Map(pools), gauges: new Map(gauges) }),
    save: async (_chainId, records, sync) => {
      for (const item of records.pools) if (!pools.has(item.pool)) pools.set(item.pool, null);
      for (const item of records.gauges) gauges.set(item.gauge, item.pool);
      if (!state.sync || sync.lastSyncedBlock >= state.sync.lastSyncedBlock) state.sync = sync;
    },
    savePoolType: async (_chainId, pool, type) => void pools.set(pool, type),
  };
  return { store, state, pools, gauges };
}

export function basicPoolChain(input: {
  pools?: ChainPool[];
  /** Every pool read fails, as an RPC outage does. */
  down?: boolean;
  /** The registry scan fails, as a HyperSync outage does. */
  scanDown?: boolean;
  /** Archive tip the scan reaches. */
  tip?: bigint;
} = {}) {
  const pools = input.pools ?? FIXTURE_POOLS;
  const reads: string[] = [];
  const scans: ContractLogRequest[] = [];
  const memory = memoryCatalogStore();
  const findLogs = async (request: ContractLogRequest) => {
    scans.push(request);
    if (input.scanDown) throw new Error("HYPERSYNC_UNAVAILABLE");
    return { logs: registryLogs(pools).filter((log) => log.blockNumber >= request.fromBlock), scannedToBlock: input.tip ?? 70_000_000n };
  };
  const ethCall = async (_chainId: number, to: string, data: Hex): Promise<Hex> => {
    if (input.down) throw new Error("RPC_UNAVAILABLE");
    const { functionName } = decodeFunctionData({ abi: ABI, data });
    const pool = pools.find((item) => item.address === to.toLowerCase());
    reads.push(`${to.toLowerCase()}:${functionName}`);
    if (!pool) throw new Error("execution reverted");
    const result = functionName === "POOL_TYPE" ? stringToHex(pool.type, { size: 32 }) : pool[functionName];
    return encodeFunctionResult({ abi: ABI, functionName, result: result as never });
  };
  return { ethCall, reads, scans, findLogs, catalog: { store: memory.store, findLogs }, memory };
}
