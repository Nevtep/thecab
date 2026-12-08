/**
 * Current state of Aero basic (volatile and stable) pool positions. A position is
 * the wallet's pool shares, held in the wallet or in the pool's gauge; its
 * amounts are that share of the reserves. Basic positions have no NFT, so the
 * pools to ask about are the ones the analysis already recorded for the wallet:
 * a first deposit made after the last analysis appears with the next one.
 */
import { and, eq } from "drizzle-orm";
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";

import { getDb } from "@/server/db/client";
import { engineV2ReadModelRows } from "@/server/db/schema";
import { aeroCatalogDbStore } from "@/server/protocols/aero/catalogStore";
import { alchemyRpc } from "@/server/providers/alchemy";

import { multicall as defaultMulticall } from "./multicall";

const poolAbi = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint256, uint256, uint256)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function claimFees() returns (uint256, uint256)",
]);
const gaugeAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function earned(address) view returns (uint256)",
]);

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

export type LiveBasicPositionsDeps = {
  listCandidates?: (input: { chainId: number; walletAddress: string }) => Promise<BasicPoolCandidate[]>;
  multicall?: typeof defaultMulticall;
  rpc?: typeof alchemyRpc;
};

async function listWalletBasicPools(input: { chainId: number; walletAddress: string }): Promise<BasicPoolCandidate[]> {
  const rows = await getDb()
    .select({ rowJson: engineV2ReadModelRows.rowJson })
    .from(engineV2ReadModelRows)
    .where(and(
      eq(engineV2ReadModelRows.chainId, input.chainId),
      eq(engineV2ReadModelRows.walletAddress, input.walletAddress.toLowerCase()),
      eq(engineV2ReadModelRows.surface, "deposits"),
    ));
  const pools = [...new Set(rows.flatMap((row) => {
    const view = row.rowJson as { tokenId?: string | null; poolId?: string | null };
    const address = view.tokenId ? null : view.poolId?.split(":").at(-1)?.toLowerCase();
    return address ? [address] : [];
  }))];
  if (pools.length === 0) return [];

  const catalog = await aeroCatalogDbStore.readCatalog(input.chainId);
  const gaugeByPool = new Map([...catalog.gauges].map(([gauge, pool]) => [pool, gauge]));
  return pools.flatMap((pool) => {
    const type = catalog.pools.get(pool);
    return type === "volatile" || type === "stable"
      ? [{ pool: pool as Address, gauge: (gaugeByPool.get(pool) ?? null) as Address | null, stable: type === "stable" }]
      : [];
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
    candidates = await (deps.listCandidates ?? listWalletBasicPools)(input);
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
