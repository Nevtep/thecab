import { decodeFunctionResult, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";

import { alchemyRpc } from "@/server/providers/alchemy/rpc";

import { listProtocolContracts, type ProtocolVersion } from "@/server/protocols/registry";

import { clFactoryAbi, clGaugeAbi, clPoolAbi, npmAbi, poolFactoryAbi, poolGaugeAbi } from "./abis";
import { getAmountsForLiquidity, isInRange } from "./clMath";
import { multicall as defaultMulticall, type LiveCallResult } from "./multicall";
import { readSugarPools } from "./sugar";

export const DEFAULT_MAX_ENUMERATED_POSITIONS = 500;

export type LivePosition = {
  chainId: number;
  protocolVersion: ProtocolVersion;
  positionManager: Address;
  tokenId: string;
  custody: "wallet" | "gauge";
  gauge: Address | null;
  pool: Address | null;
  token0: Address;
  token1: Address;
  tickSpacing: number;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  currentTick: number | null;
  /** Pool `slot0` square-root price at this block; absent in fallbacks persisted before it was read. */
  sqrtPriceX96?: string | null;
  /** Pool `fee()` in pips at this block; absent in fallbacks persisted before it was read. */
  feePips?: number | null;
  amount0: string | null;
  amount1: string | null;
  inRange: boolean | null;
  closed: boolean;
  /** Uncollected trading fees; only for unstaked positions (staked fees go to the gauge). */
  pendingFees: { amount0: string; amount1: string } | null;
  /** Pending gauge emissions (reward token raw units); only for staked positions. */
  pendingEmissionsRaw: string | null;
  /** Token the gauge pays, read from the gauge itself; `null` when unstaked or unreadable. */
  rewardToken?: Address | null;
  reasonCodes: string[];
};

/** Emissions the gauge only reports per wallet and that cover several positions (not split). */
export type LiveGaugeEmissions = {
  chainId: number;
  protocolVersion: ProtocolVersion;
  gauge: Address;
  rewardToken: Address | null;
  amountRaw: string;
  tokenIds: string[];
};

export type LivePositionsResult = {
  positions: LivePosition[];
  gaugeEmissions?: LiveGaugeEmissions[];
  coverage: "full" | "partial";
  reasonCodes: string[];
};

type Family = { version: ProtocolVersion; npm: Address };
type Multicall = typeof defaultMulticall;

function families(chainId: number): Family[] {
  return listProtocolContracts({ chainId })
    .filter((entry) => entry.role === "position_manager" && entry.protocolVersion !== "shared")
    .map((entry) => ({ version: entry.protocolVersion as ProtocolVersion, npm: entry.address as Address }));
}

const feeOracleAbi = parseAbi([
  "function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) returns (uint256 amount0,uint256 amount1)",
  "function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) returns (uint256 amount0,uint256 amount1)",
  "function multicall(bytes[] data) returns (bytes[] results)",
]);
const MAX_UINT128 = (1n << 128n) - 1n;

/**
 * Pending trading fees of an UNSTAKED Slipstream position, as the contract itself computes them.
 * `collect` alone only returns `tokensOwed`; fee growth is credited when the position is poked, and
 * the Uniswap V3 feeGrowthInside formula does NOT reproduce Slipstream's NPM accounting (verified
 * against the chain: 7 of 10 sampled in-range positions disagreed). So the owner's call
 * `multicall([decreaseLiquidity(1 unit), collect])` is simulated with `eth_call`; the principal that
 * `decreaseLiquidity` itself reports for that unit is subtracted from what `collect` returns.
 */
export async function simulatePendingFees(input: {
  chainId: number; block: bigint; owner: Address; positionManager: Address; tokenId: bigint;
  rpc: typeof alchemyRpc;
}) {
  try {
    const poke = encodeFunctionData({ abi: feeOracleAbi, functionName: "decreaseLiquidity", args: [{ tokenId: input.tokenId, liquidity: 1n, amount0Min: 0n, amount1Min: 0n, deadline: 1n << 40n }] });
    const collect = encodeFunctionData({ abi: feeOracleAbi, functionName: "collect", args: [{ tokenId: input.tokenId, recipient: input.owner, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }] });
    const data = encodeFunctionData({ abi: feeOracleAbi, functionName: "multicall", args: [[poke, collect]] });
    const raw = await input.rpc<Hex>("eth_call", [{ from: input.owner, to: input.positionManager, data }, `0x${input.block.toString(16)}`], { chainId: input.chainId, cacheTtlMs: 0 });
    const results = decodeFunctionResult({ abi: feeOracleAbi, functionName: "multicall", data: raw }) as readonly Hex[];
    const [collected0, collected1] = decodeFunctionResult({ abi: feeOracleAbi, functionName: "collect", data: results[1] }) as readonly [bigint, bigint];
    const [principal0, principal1] = decodeFunctionResult({ abi: feeOracleAbi, functionName: "decreaseLiquidity", data: results[0] }) as readonly [bigint, bigint];
    const clamp = (v: bigint) => (v < 0n ? 0n : v);
    return { amount0: clamp(collected0 - principal0).toString(), amount1: clamp(collected1 - principal1).toString() };
  } catch {
    return null;
  }
}

const value = <T,>(result: LiveCallResult | undefined): T | null => (result && result.status === "success" ? (result.value as T) : null);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * Gauges where the wallet may have a staked position of one family: those of the pools
 * Sugar names for the wallet that belong to this family's factory. A pool of another
 * factory has its token IDs in another position manager.
 */
async function candidateGauges(input: { chainId: number; walletAddress: Address; family: Family; factory: Promise<Address | null>; block: bigint; mc: Multicall }) {
  const { chainId, block, mc, family } = input;
  const sugar = await readSugarPools({ chainId, walletAddress: input.walletAddress, block, version: family.version, multicall: mc });
  if (!sugar) return null;
  const pools = sugar.pools.filter((entry) => entry.concentrated).map((entry) => entry.pool);
  if (pools.length === 0) return { gauges: [] as Address[], complete: sugar.complete };

  const factory = await input.factory;
  if (!factory) return null;
  const results = await mc({
    chainId, block,
    calls: pools.flatMap((pool) => [
      { target: pool, abi: poolFactoryAbi, functionName: "factory" },
      { target: pool, abi: poolGaugeAbi, functionName: "gauge" },
    ]),
  });
  let complete = sugar.complete;
  const gauges = pools.flatMap((_, i) => {
    const of = value<Address>(results[i * 2]);
    const gauge = value<Address>(results[i * 2 + 1]);
    if (!of || !gauge) {
      complete = false;
      return [];
    }
    return of.toLowerCase() === factory.toLowerCase() && gauge !== ZERO_ADDRESS ? [gauge] : [];
  });
  return { gauges: [...new Set(gauges)], complete };
}

export async function readLivePositions(input: {
  chainId: number;
  walletAddress: string;
  block: bigint;
  maxEnumeratedPositions?: number;
  multicall?: Multicall;
  rpc?: typeof alchemyRpc;
}): Promise<LivePositionsResult> {
  const mc = input.multicall ?? defaultMulticall;
  const { chainId, block } = input;
  const wallet = input.walletAddress.toLowerCase() as Address;
  const max = input.maxEnumeratedPositions ?? DEFAULT_MAX_ENUMERATED_POSITIONS;
  const reasonCodes = new Set<string>();

  // Families are read at the same block and do not depend on each other.
  const read = await Promise.all(families(chainId).map(async (family) => {
    const positions: LivePosition[] = [];
    const gaugeEmissions: LiveGaugeEmissions[] = [];
    const tag = family.version;
    // Neither the factory nor the staked search depends on what the wallet holds.
    const factoryRead = mc({ chainId, block, calls: [{ target: family.npm, abi: npmAbi, functionName: "factory" }] }).then((r) => value<Address>(r[0]));
    const discoveryRead = candidateGauges({ chainId, walletAddress: wallet, family, factory: factoryRead, block, mc });
    // Awaited below; these keep an early rejection from being reported as unhandled.
    factoryRead.catch(() => {});
    discoveryRead.catch(() => {});

    // 1. Unstaked: positions held by the wallet.
    const balance = value<bigint>((await mc({ chainId, block, calls: [{ target: family.npm, abi: npmAbi, functionName: "balanceOf", args: [wallet] }] }))[0]);
    // A failed wallet read does not hide gauge-custodied positions, which are enumerated apart.
    if (balance === null) reasonCodes.add(`wallet_enumeration_unavailable:${tag}`);
    const held = balance ?? 0n;
    const count = Number(held > BigInt(max) ? BigInt(max) : held);
    if (held > BigInt(max)) reasonCodes.add(`enumeration_limit_reached:${tag}`);
    const walletIds = (await mc({ chainId, block, calls: Array.from({ length: count }, (_, i) => ({ target: family.npm, abi: npmAbi, functionName: "tokenOfOwnerByIndex", args: [wallet, BigInt(i)] })) }))
      .flatMap((r) => (r.status === "success" ? [r.value as bigint] : []));
    if (walletIds.length < count) reasonCodes.add(`wallet_enumeration_incomplete:${tag}`);

    // 2. Staked: gauge.stakedValues(wallet) over the gauges of the wallet's pools.
    const stakedByGauge = new Map<bigint, Address>();
    const discovery = await discoveryRead;
    if (discovery === null) {
      reasonCodes.add(`staked_enumeration_unavailable:${tag}`);
    } else {
      if (!discovery.complete) reasonCodes.add(`gauge_discovery_incomplete:${tag}`);
      const { gauges } = discovery;
      const staked = await mc({ chainId, block, calls: gauges.map((gauge) => ({ target: gauge, abi: clGaugeAbi, functionName: "stakedValues", args: [wallet] })) });
      staked.forEach((result, i) => {
        if (result.status !== "success") reasonCodes.add(`staked_enumeration_incomplete:${tag}`);
        for (const id of value<bigint[]>(result) ?? []) stakedByGauge.set(id, gauges[i]);
      });
    }

    const all = [...walletIds.map((id) => ({ id, gauge: null as Address | null })), ...[...stakedByGauge].map(([id, gauge]) => ({ id, gauge }))];
    if (all.length === 0) return { positions, gaugeEmissions };

    // 3. Position data + pool addresses.
    const factory = await factoryRead;
    const posResults = await mc({ chainId, block, calls: all.map((p) => ({ target: family.npm, abi: npmAbi, functionName: "positions", args: [p.id] })) });
    const decoded = all.map((p, i) => ({ ...p, raw: value<readonly unknown[]>(posResults[i]) }));
    const readable = decoded.filter((p): p is typeof p & { raw: readonly unknown[] } => p.raw !== null);
    for (const p of decoded) if (p.raw === null) reasonCodes.add(`position_read_failed:${tag}`);

    const poolKeys = [...new Set(readable.map((p) => `${p.raw[2]}:${p.raw[3]}:${p.raw[4]}`))];
    const poolResults = factory
      ? await mc({ chainId, block, calls: poolKeys.map((k) => { const [t0, t1, ts] = k.split(":"); return { target: factory, abi: clFactoryAbi, functionName: "getPool", args: [t0 as Address, t1 as Address, Number(ts)] }; }) })
      : [];
    const poolByKey = new Map(poolKeys.map((k, i) => [k, value<Address>(poolResults[i])]));
    const pools = [...new Set([...poolByKey.values()].filter((p): p is Address => Boolean(p)))];

    const poolState = new Map<Address, { sqrt: bigint; tick: number; fee: number | null }>();
    const stateResults = await mc({
      chainId,
      block,
      calls: pools.flatMap((pool) => [
        { target: pool, abi: clPoolAbi, functionName: "slot0" },
        { target: pool, abi: clPoolAbi, functionName: "fee" },
      ]),
    });
    pools.forEach((pool, i) => {
      const slot0 = value<readonly [bigint, number]>(stateResults[2 * i]);
      const fee = value<number | bigint>(stateResults[2 * i + 1]);
      if (slot0) poolState.set(pool, { sqrt: slot0[0], tick: Number(slot0[1]), fee: fee === null ? null : Number(fee) });
    });

    // 4. Per-position earned (staked emissions); it needs the gauge and token ID, not the pool.
    const earnedCalls: Array<{ key: string; call: Parameters<Multicall>[0]["calls"][number] }> = [];
    const gaugeLevelCalls = new Map<Address, Parameters<Multicall>[0]["calls"][number]>();
    for (const p of readable) {
      if (p.gauge) {
        earnedCalls.push({ key: String(p.id), call: { target: p.gauge, abi: clGaugeAbi, functionName: "earned", args: [wallet, p.id] } });
        gaugeLevelCalls.set(p.gauge, { target: p.gauge, abi: clGaugeAbi, functionName: "earned", args: [wallet] });
      }
    }
    const earnedResults = await mc({ chainId, block, calls: earnedCalls.map((c) => c.call) });
    const earned = new Map(earnedCalls.map((c, i) => [c.key, value<bigint>(earnedResults[i])]));
    // Aero (new) gauges only answer earned(wallet): the amount covers every position the wallet
    // has in that gauge. It is attributed to a position only when it is the wallet's sole one there;
    // otherwise it stays unresolved (no invented split).
    const gaugeLevelEarned = new Map<Address, bigint | null>();
    if (earnedCalls.some((_, i) => value<bigint>(earnedResults[i]) === null)) {
      const gaugeList = [...gaugeLevelCalls.keys()];
      const gaugeLevelResults = await mc({ chainId, block, calls: gaugeList.map((g) => gaugeLevelCalls.get(g)!) });
      gaugeList.forEach((g, i) => gaugeLevelEarned.set(g, value<bigint>(gaugeLevelResults[i])));
    }
    // Counted over every enumerated ID: an unreadable position still shares the wallet-level total.
    const idsByGauge = new Map<Address, string[]>();
    for (const [id, gauge] of stakedByGauge) idsByGauge.set(gauge, [...(idsByGauge.get(gauge) ?? []), id.toString()]);

    const stakedGauges = [...idsByGauge.keys()];
    const rewardResults = await mc({ chainId, block, calls: stakedGauges.map((gauge) => ({ target: gauge, abi: clGaugeAbi, functionName: "rewardToken" })) });
    // New Aero CL gauges expose no rewardToken(): claims mint the new AERO to the wallet for exactly
    // the earned amount, so that token comes from the registry. Other versions stay unresolved.
    const defaultRewardToken = family.version === "aero"
      ? (listProtocolContracts({ chainId }).find((entry) => entry.role === "aero_token" && entry.protocolVersion === "aero")?.address as Address | undefined) ?? null
      : null;
    const rewardTokens = new Map(stakedGauges.map((gauge, i) => [gauge, value<Address>(rewardResults[i]) ?? defaultRewardToken]));
    const sharedGauges = new Set<Address>();

    for (const p of readable) {
      const [, , token0, token1, tickSpacing, tickLower, tickUpper, liquidity] = p.raw as [bigint, string, Address, Address, number, number, number, bigint];
      const pool = poolByKey.get(`${token0}:${token1}:${tickSpacing}`) ?? null;
      const state = pool ? poolState.get(pool) : undefined;
      const codes: string[] = [];
      if (!pool) codes.push("pool_unresolved");
      else if (!state) codes.push("pool_state_unavailable");

      const amounts = state ? getAmountsForLiquidity({ sqrtRatioX96: state.sqrt, tickLower: Number(tickLower), tickUpper: Number(tickUpper), liquidity }) : null;
      let pendingFees: LivePosition["pendingFees"] = null;
      if (!p.gauge && liquidity > 0n) {
        pendingFees = await simulatePendingFees({ chainId, block, owner: wallet, positionManager: family.npm, tokenId: p.id, rpc: input.rpc ?? alchemyRpc });
        if (!pendingFees) codes.push("pending_fees_unavailable");
      }
      let earnedValue = p.gauge ? earned.get(String(p.id)) ?? null : null;
      if (p.gauge && earnedValue === null) {
        const gaugeLevel = gaugeLevelEarned.get(p.gauge) ?? null;
        if (gaugeLevel !== null && idsByGauge.get(p.gauge)?.length === 1) earnedValue = gaugeLevel;
        else {
          codes.push(gaugeLevel !== null ? "earned_shared_across_gauge_positions" : "earned_unavailable");
          if (gaugeLevel !== null && !sharedGauges.has(p.gauge)) {
            sharedGauges.add(p.gauge);
            gaugeEmissions.push({ chainId, protocolVersion: family.version, gauge: p.gauge, rewardToken: rewardTokens.get(p.gauge) ?? null, amountRaw: gaugeLevel.toString(), tokenIds: idsByGauge.get(p.gauge)! });
          }
        }
      }
      const rewardToken = p.gauge ? rewardTokens.get(p.gauge) ?? null : null;
      if (p.gauge && !rewardToken) codes.push("reward_token_unavailable");
      for (const code of codes) reasonCodes.add(`${code}:${tag}`);

      positions.push({
        chainId, protocolVersion: family.version, positionManager: family.npm, tokenId: p.id.toString(),
        custody: p.gauge ? "gauge" : "wallet", gauge: p.gauge, pool, token0, token1,
        tickSpacing: Number(tickSpacing), tickLower: Number(tickLower), tickUpper: Number(tickUpper),
        liquidity: liquidity.toString(), currentTick: state?.tick ?? null,
        sqrtPriceX96: state ? state.sqrt.toString() : null, feePips: state?.fee ?? null,
        amount0: amounts ? amounts.amount0.toString() : null, amount1: amounts ? amounts.amount1.toString() : null,
        inRange: state ? isInRange(state.tick, Number(tickLower), Number(tickUpper)) : null,
        closed: liquidity === 0n, pendingFees,
        pendingEmissionsRaw: earnedValue === null ? null : earnedValue.toString(), rewardToken, reasonCodes: codes,
      });
    }
    return { positions, gaugeEmissions };
  }));

  const positions = read.flatMap((family) => family.positions);
  const gaugeEmissions = read.flatMap((family) => family.gaugeEmissions);
  return { positions, gaugeEmissions, coverage: reasonCodes.size === 0 ? "full" : "partial", reasonCodes: [...reasonCodes].sort() };
}
