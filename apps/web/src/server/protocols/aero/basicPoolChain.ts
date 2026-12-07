/**
 * Test support: SYNTHETIC `eth_call` answers of the Aero FactoryRegistry, pool
 * factories, basic pools and gauges, shaped by their on-chain reads. Addresses
 * of the AERO/USDC pool and its gauge are the real ones read on 2026-12-07.
 */
import { decodeFunctionData, encodeFunctionResult, parseAbi, stringToHex, type Hex } from "viem";

const ABI = parseAbi([
  "function targetToFactory(address) view returns (address)",
  "function gaugeToTarget(address) view returns (address)",
  "function isPool(address) view returns (bool)",
  "function POOL_TYPE() view returns (bytes32)",
  "function stakingToken() view returns (address)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
]);
const ZERO = "0x0000000000000000000000000000000000000000";

export const FACTORY_REGISTRY = "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e";
export const VOLATILE_FACTORY = "0x8e6a9fcd1d638cc760ffba397605fe3355de76d2";
export const STABLE_FACTORY = "0x78589e876edcebdce72ee3436ab3c9ad3a7cef2d";

export type ChainPool = {
  address: string;
  factory: string;
  type: "V2_VOLATILE" | "V2_STABLE";
  token0: string;
  token1: string;
  gauge?: string;
};

export const AERO_USDC_POOL: ChainPool = {
  address: "0xf634058dc94e6bf8e828e27621320c423bc8b18e",
  factory: VOLATILE_FACTORY,
  type: "V2_VOLATILE",
  token0: "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee",
  token1: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  gauge: "0xd424ba8ca9d4e278753de76651a0095451e65cd1",
};

export function basicPoolChain(input: {
  pools?: ChainPool[];
  /** Contracts that answer `stakingToken()` but that no registry recorded. */
  impostorGauges?: Record<string, string>;
  /** Every read fails, as an RPC outage does. */
  down?: boolean;
} = {}) {
  const pools = input.pools ?? [AERO_USDC_POOL];
  const reads: string[] = [];
  const ethCall = async (_chainId: number, to: string, data: Hex): Promise<Hex> => {
    if (input.down) throw new Error("RPC_UNAVAILABLE");
    const { functionName, args } = decodeFunctionData({ abi: ABI, data });
    const target = to.toLowerCase();
    const argument = String(args?.[0] ?? "").toLowerCase();
    reads.push(`${target}:${functionName}`);
    const pool = pools.find((item) => item.address === target);
    const result = (value: unknown) => encodeFunctionResult({ abi: ABI, functionName, result: value as never });
    if (target === FACTORY_REGISTRY && functionName === "targetToFactory") {
      return result(pools.find((item) => item.address === argument)?.factory ?? ZERO);
    }
    if (target === FACTORY_REGISTRY && functionName === "gaugeToTarget") {
      return result(pools.find((item) => item.gauge === argument)?.address ?? ZERO);
    }
    if (functionName === "isPool") return result(pools.some((item) => item.address === argument && item.factory === target));
    if (pool && functionName === "POOL_TYPE") return result(stringToHex(pool.type, { size: 32 }));
    if (pool && functionName === "token0") return result(pool.token0);
    if (pool && functionName === "token1") return result(pool.token1);
    const staked = pools.find((item) => item.gauge === target)?.address ?? input.impostorGauges?.[target];
    if (staked && functionName === "stakingToken") return result(staked);
    throw new Error("execution reverted");
  };
  return { ethCall, reads };
}
