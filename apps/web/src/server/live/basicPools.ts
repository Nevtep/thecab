/**
 * Current state of Aero basic (volatile and stable) pool positions, read from the
 * chain only. A position is the wallet's pool shares, held in the wallet or in the
 * pool's gauge; its amounts are that share of the reserves. Unstaked shares are
 * found in the wallet's token holdings. Staked shares are not held by the wallet,
 * so the gauges listed by the protocol's FactoryRegistry are asked. The registry
 * also says which held tokens are real pools. No database or analysis is involved.
 */
import { decodeFunctionResult, encodeFunctionData, hexToString, parseAbi, type Address, type Hex } from "viem";

import { listProtocolContracts } from "@/server/protocols/registry";
import { alchemyRpc } from "@/server/providers/alchemy";
import { getAlchemyWalletTokens } from "@/server/providers/alchemy/getWalletTokens";

import { multicall as defaultMulticall } from "./multicall";

const poolAbi = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint256, uint256, uint256)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function claimFees() returns (uint256, uint256)",
  "function POOL_TYPE() view returns (bytes32)",
]);
const gaugeAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function earned(address) view returns (uint256)",
]);

const registryAbi = parseAbi([
  "function gaugeFactories() view returns (address[])",
  "function factoryToGauges(address) view returns (address[])",
  "function gaugeToTarget(address) view returns (address)",
  "function targetToFactory(address) view returns (address)",
  "function targetToGauge(address) view returns (address)",
]);
const NO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type BasicPoolCandidate = { pool: Address; gauge: Address | null; stable: boolean };

export type LiveBasicPosition = BasicPoolCandidate & {
  token0: Address;
  token1: Address;
  stakedSharesRaw: string;
  walletSharesRaw: string;
  amount0Raw: string;
  amount1Raw: string;
  /** Null when it could not be read. */
  pendingEmissionsRaw: string | null;
  fees0Raw: string | null;
  fees1Raw: string | null;
};

export type LiveBasicPositionsResult = { positions: LiveBasicPosition[]; reasonCodes: string[] };

type BasicPoolQuery = { chainId: number; walletAddress: string; block: bigint };

export type LiveBasicPositionsDeps = {
  listCandidates?: (input: BasicPoolQuery) => Promise<BasicPoolCandidate[]>;
  listHeldTokens?: (walletAddress: string, chainId: number) => Promise<{
    result: Array<{ token_address: string | null }>;
    truncated: boolean;
    failedBalanceCount: number;
  }>;
  multicall?: typeof defaultMulticall;
  rpc?: typeof alchemyRpc;
};

/** Pools where the wallet holds shares now, directly or staked in a gauge. */
async function discoverWalletBasicPools(
  input: BasicPoolQuery,
  deps: LiveBasicPositionsDeps,
  reasonCodes: Set<string>,
): Promise<BasicPoolCandidate[]> {
  const registry = listProtocolContracts({ chainId: input.chainId, role: "factory_registry" })[0]?.address as Address | undefined;
  if (!registry) return [];

  const wallet = input.walletAddress.toLowerCase() as Address;
  const mc = deps.multicall ?? defaultMulticall;
  const read = (calls: Parameters<typeof defaultMulticall>[0]["calls"]) =>
    mc({ chainId: input.chainId, block: input.block, calls });
  /** Registry answers are required: a failed one means discovery is not complete. */
  const ask = async <T,>(functionName: string, args: Address[]) => {
    const results = await read(args.map((arg) => ({ target: registry, abi: registryAbi, functionName, args: [arg] })));
    return results.map((result) => {
      if (result.status !== "success") throw new Error(`${functionName}_unavailable`);
      return result.value as T;
    });
  };

  const [factories] = await read([{ target: registry, abi: registryAbi, functionName: "gaugeFactories" }]);
  if (factories.status !== "success") throw new Error("gauge_factories_unavailable");
  const gauges = (await ask<Address[]>("factoryToGauges", factories.value as Address[])).flat();

  // A revert means the gauge has no share balance, which is true of concentrated ones.
  const staked = await read(gauges.map((target) => ({ target, abi: gaugeAbi, functionName: "balanceOf", args: [wallet] })));
  const stakedGauges = gauges.filter((_, index) => {
    const result = staked[index];
    return result.status === "success" && (result.value as bigint) > 0n;
  });
  const gaugeByPool = new Map<Address, Address>();
  const stakedPools = await ask<Address>("gaugeToTarget", stakedGauges);
  stakedPools.forEach((pool, index) => gaugeByPool.set(pool.toLowerCase() as Address, stakedGauges[index]));

  const holdings = await (deps.listHeldTokens ?? getAlchemyWalletTokens)(wallet, input.chainId);
  if (holdings.truncated || holdings.failedBalanceCount > 0) reasonCodes.add("basic_position_discovery_unavailable");
  const held = holdings.result.flatMap((token) => {
    const address = token.token_address?.toLowerCase() as Address | undefined;
    return address && !gaugeByPool.has(address) ? [address] : [];
  });
  const factoriesOfHeld = await ask<Address>("targetToFactory", held);
  const heldPools = held.filter((_, index) => factoriesOfHeld[index] !== NO_ADDRESS);
  const heldGauges = await ask<Address>("targetToGauge", heldPools);
  const found = new Map<Address, Address | null>(gaugeByPool);
  heldPools.forEach((pool, index) => found.set(pool, heldGauges[index] === NO_ADDRESS ? null : heldGauges[index]));

  const candidates = [...found];
  const types = await read(candidates.map(([target]) => ({ target, abi: poolAbi, functionName: "POOL_TYPE" })));
  return candidates.flatMap(([pool, gauge], index) => {
    const result = types[index];
    const type = result.status === "success" ? hexToString(result.value as Hex, { size: 32 }) : null;
    return type === "V2_VOLATILE" || type === "V2_STABLE" ? [{ pool, gauge, stable: type === "V2_STABLE" }] : [];
  });
}

/** What `claimFees` would pay the wallet now; a read-only simulation. */
async function simulateFees(input: { chainId: number; block: bigint; owner: Address; pool: Address; rpc: typeof alchemyRpc }) {
  try {
    const data = encodeFunctionData({ abi: poolAbi, functionName: "claimFees" });
    const raw = await input.rpc<Hex>("eth_call", [{ from: input.owner, to: input.pool, data }, `0x${input.block.toString(16)}`], { chainId: input.chainId, cacheTtlMs: 0 });
    const [amount0, amount1] = decodeFunctionResult({ abi: poolAbi, functionName: "claimFees", data: raw });
    return { amount0: amount0.toString(), amount1: amount1.toString() };
  } catch {
    return null;
  }
}

export async function readLiveBasicPositions(
  input: { chainId: number; walletAddress: string; block: bigint },
  deps: LiveBasicPositionsDeps = {},
): Promise<LiveBasicPositionsResult> {
  const reasonCodes = new Set<string>();
  const positions: LiveBasicPosition[] = [];
  let candidates: BasicPoolCandidate[];
  try {
    candidates = await (deps.listCandidates ? deps.listCandidates(input) : discoverWalletBasicPools(input, deps, reasonCodes));
  } catch {
    return { positions, reasonCodes: ["basic_position_discovery_unavailable"] };
  }

  const mc = deps.multicall ?? defaultMulticall;
  const wallet = input.walletAddress.toLowerCase() as Address;
  for (const candidate of candidates) {
    try {
      const { pool, gauge } = candidate;
      const results = await mc({
        chainId: input.chainId,
        block: input.block,
        calls: [
          { target: pool, abi: poolAbi, functionName: "balanceOf", args: [wallet] },
          { target: pool, abi: poolAbi, functionName: "totalSupply" },
          { target: pool, abi: poolAbi, functionName: "getReserves" },
          { target: pool, abi: poolAbi, functionName: "token0" },
          { target: pool, abi: poolAbi, functionName: "token1" },
          ...(gauge ? [
            { target: gauge, abi: gaugeAbi, functionName: "balanceOf", args: [wallet] },
            { target: gauge, abi: gaugeAbi, functionName: "earned", args: [wallet] },
          ] : []),
        ],
      });
      const [held, supply, reserves, token0, token1, staked, earned] = results.map((r) => (r.status === "success" ? r.value : null));
      const walletShares = held as bigint | null;
      const stakedShares = gauge ? staked as bigint | null : 0n;
      if (walletShares === null || stakedShares === null) throw new Error("shares_unavailable");
      const shares = walletShares + stakedShares;
      if (shares === 0n) continue;
      const totalSupply = supply as bigint | null;
      if (!totalSupply || !reserves || !token0 || !token1) throw new Error("pool_state_unavailable");
      const [reserve0, reserve1] = reserves as readonly [bigint, bigint, bigint];
      const fees = await simulateFees({ chainId: input.chainId, block: input.block, owner: wallet, pool, rpc: deps.rpc ?? alchemyRpc });
      positions.push({
        ...candidate,
        token0: token0 as Address,
        token1: token1 as Address,
        stakedSharesRaw: stakedShares.toString(),
        walletSharesRaw: walletShares.toString(),
        amount0Raw: (reserve0 * shares / totalSupply).toString(),
        amount1Raw: (reserve1 * shares / totalSupply).toString(),
        pendingEmissionsRaw: gauge ? (earned as bigint | null)?.toString() ?? null : "0",
        fees0Raw: fees?.amount0 ?? null,
        fees1Raw: fees?.amount1 ?? null,
      });
    } catch {
      reasonCodes.add("basic_position_read_incomplete");
    }
  }

  return { positions, reasonCodes: [...reasonCodes].sort() };
}
