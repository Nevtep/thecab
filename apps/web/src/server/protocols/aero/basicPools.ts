/**
 * Verification of Aero basic (volatile or stable) pools and their gauges from
 * on-chain state (odd/tasks/aero-fase-2-protocolo-aero.md S13). Workers only.
 *
 * What a contract says about itself proves nothing. The evidence is the verified
 * `FactoryRegistry` of the LeafVoter: only a registered target factory can record
 * a pool (`targetToFactory`) and only the GaugeManager can record a gauge
 * (`gaugeToTarget`). A pool must also be one of the verified basic factories'
 * (`isPool`), and a gauge must stake that same pool (`stakingToken`).
 */
import { decodeFunctionResult, encodeFunctionData, hexToString, parseAbi, type Hex } from "viem";

import { listProtocolContracts } from "@/server/protocols/registry";

const ABI = parseAbi([
  "function targetToFactory(address) view returns (address)",
  "function gaugeToTarget(address) view returns (address)",
  "function isPool(address) view returns (bool)",
  "function POOL_TYPE() view returns (bytes32)",
  "function stakingToken() view returns (address)",
]);
const POOL_TYPES: Record<string, BasicPoolType> = { V2_VOLATILE: "volatile", V2_STABLE: "stable" };

export type BasicPoolType = "volatile" | "stable";

export type AeroBasicFacts = {
  /** Verified basic pools. */
  pools: ReadonlyMap<string, BasicPoolType>;
  /** Verified basic gauges and the pool each one stakes. */
  gauges: ReadonlyMap<string, string>;
  /** Candidates that could not be read: nothing is concluded about them. */
  unavailable: ReadonlySet<string>;
};

export const NO_AERO_BASIC_FACTS: AeroBasicFacts = { pools: new Map(), gauges: new Map(), unavailable: new Set() };

export type EthCall = (chainId: number, to: string, data: Hex) => Promise<Hex>;

/** The registry of a chain; null where Aero basic pools cannot be verified. */
export function aeroFactoryRegistry(chainId: number) {
  return listProtocolContracts({ chainId, role: "factory_registry" })[0] ?? null;
}

export async function resolveAeroBasicFacts(input: {
  chainId: number;
  pools?: Iterable<string>;
  gauges?: Iterable<string>;
  ethCall: EthCall;
}): Promise<AeroBasicFacts> {
  const registry = aeroFactoryRegistry(input.chainId);
  const pools = new Map<string, BasicPoolType>();
  const gauges = new Map<string, string>();
  const unavailable = new Set<string>();
  if (!registry) return { pools, gauges, unavailable };
  const basicFactories = new Set(
    listProtocolContracts({ chainId: input.chainId, role: "basic_pool_factory" }).map((item) => item.address),
  );

  const read = async (
    to: string,
    functionName: (typeof ABI)[number]["name"],
    argument?: string,
  ): Promise<unknown> => {
    const data = encodeFunctionData({ abi: ABI, functionName, args: argument ? [argument as Hex] : undefined } as never);
    return decodeFunctionResult({ abi: ABI, functionName, data: await input.ethCall(input.chainId, to, data) });
  };
  const readAddress = async (...args: Parameters<typeof read>) => String(await read(...args)).toLowerCase();

  const verifiedPools = new Map<string, Promise<BasicPoolType | null>>();
  const verifyPool = (pool: string) => {
    const known = verifiedPools.get(pool) ?? (async () => {
      const factory = await readAddress(registry.address, "targetToFactory", pool);
      if (!basicFactories.has(factory) || await read(factory, "isPool", pool) !== true) return null;
      return POOL_TYPES[hexToString(await read(pool, "POOL_TYPE") as Hex, { size: 32 })] ?? null;
    })();
    verifiedPools.set(pool, known);
    return known;
  };
  const lowered = (addresses: Iterable<string> | undefined) => new Set([...addresses ?? []].map((item) => item.toLowerCase()));

  for (const pool of lowered(input.pools)) {
    try {
      const type = await verifyPool(pool);
      if (type) pools.set(pool, type);
    } catch {
      unavailable.add(pool);
    }
  }
  for (const gauge of lowered(input.gauges)) {
    try {
      const pool = await readAddress(registry.address, "gaugeToTarget", gauge);
      if (/^0x0{40}$/.test(pool)) continue;
      const type = await verifyPool(pool);
      if (!type || await readAddress(gauge, "stakingToken") !== pool) continue;
      pools.set(pool, type);
      gauges.set(gauge, pool);
    } catch {
      unavailable.add(gauge);
    }
  }
  return { pools, gauges, unavailable };
}
