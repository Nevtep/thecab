import { decodeFunctionResult, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";

import { alchemyRpc } from "@/server/providers/alchemy/rpc";

import { listProtocolContracts, type ProtocolVersion } from "@/server/protocols/registry";

import { clFactoryAbi, clGaugeAbi, clPoolAbi, npmAbi, poolGaugeAbi, voterAbi } from "./abis";
import { getAmountsForLiquidity, isInRange } from "./clMath";
import { multicall as defaultMulticall, type LiveCallResult } from "./multicall";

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

type Family = { version: ProtocolVersion; npm: Address; voter: Address | null };
type Multicall = typeof defaultMulticall;

/** Factory pools never change index and a pool's gauge never changes once set, so both are kept. */
const factoryRegistry = new Map<string, { pools: Map<number, Address>; gauges: Map<Address, Address>; checked: Set<Address>; recheckedAt: number }>();
/** How often pools that had no gauge are asked again (a gauge can be created later). */
const GAUGE_RECHECK_MS = 5 * 60 * 1000;

function families(chainId: number): Family[] {
  const entries = listProtocolContracts({ chainId });
  const voter = entries.find((entry) => entry.role === "voter");
  return entries
    .filter((entry) => entry.role === "position_manager" && entry.protocolVersion !== "shared")
    .map((entry) => ({
      version: entry.protocolVersion as ProtocolVersion,
      npm: entry.address as Address,
      // The registry's Voter is evidenced as used before and after the migration ("shared");
      // a Voter tied to one version only serves that version.
      voter: voter && (voter.protocolVersion === "shared" || voter.protocolVersion === entry.protocolVersion) ? (voter.address as Address) : null,
    }));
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
 * `multicall([decreaseLiquidity(1 unit), collect])` is simulated with `eth_call`; the 1 liquidity
 * unit's principal is subtracted, leaving at most a few wei of rounding.
 */
export async function simulatePendingFees(input: {
  chainId: number; block: bigint; owner: Address; positionManager: Address; tokenId: bigint;
  tickLower: number; tickUpper: number; sqrtRatioX96: bigint | null; rpc: typeof alchemyRpc;
}) {
  try {
    const poke = encodeFunctionData({ abi: feeOracleAbi, functionName: "decreaseLiquidity", args: [{ tokenId: input.tokenId, liquidity: 1n, amount0Min: 0n, amount1Min: 0n, deadline: 1n << 40n }] });
    const collect = encodeFunctionData({ abi: feeOracleAbi, functionName: "collect", args: [{ tokenId: input.tokenId, recipient: input.owner, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }] });
    const data = encodeFunctionData({ abi: feeOracleAbi, functionName: "multicall", args: [[poke, collect]] });
    const raw = await input.rpc<Hex>("eth_call", [{ from: input.owner, to: input.positionManager, data }, `0x${input.block.toString(16)}`], { chainId: input.chainId, cacheTtlMs: 0 });
    const results = decodeFunctionResult({ abi: feeOracleAbi, functionName: "multicall", data: raw }) as readonly Hex[];
    const [collected0, collected1] = decodeFunctionResult({ abi: feeOracleAbi, functionName: "collect", data: results[1] }) as readonly [bigint, bigint];
    const dust = input.sqrtRatioX96 === null ? { amount0: 0n, amount1: 0n } : getAmountsForLiquidity({ sqrtRatioX96: input.sqrtRatioX96, tickLower: input.tickLower, tickUpper: input.tickUpper, liquidity: 1n });
    const clamp = (v: bigint) => (v < 0n ? 0n : v);
    return { amount0: clamp(collected0 - dust.amount0).toString(), amount1: clamp(collected1 - dust.amount1).toString() };
  } catch {
    return null;
  }
}

const value = <T,>(result: LiveCallResult | undefined): T | null => (result && result.status === "success" ? (result.value as T) : null);

/**
 * CL gauges of one family. Primary source is the family's own pool factory
 * (`allPools(i)` -> `pool.gauge()`), which works for both the legacy and the Aero (new) factory;
 * the Voter registry is only a fallback when the factory cannot be enumerated.
 * New pools are picked up on every call and newly created gauges within `GAUGE_RECHECK_MS`;
 * `complete` is false when any lookup failed, and failed lookups are retried on the next call.
 */
export async function discoverClGauges(input: { chainId: number; family: Family; block: bigint; mc: Multicall }): Promise<{ gauges: Address[]; complete: boolean } | null> {
  return (await discoverGaugesFromFactory(input)) ?? (await discoverGaugesFromVoter(input));
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const FACTORY_BATCH = 900;

async function discoverGaugesFromFactory(input: { chainId: number; family: Family; block: bigint; mc: Multicall }) {
  const { chainId, block, mc, family } = input;
  const factory = value<Address>((await mc({ chainId, block, calls: [{ target: family.npm, abi: npmAbi, functionName: "factory" }] }))[0]);
  if (!factory) return null;
  const total = value<bigint>((await mc({ chainId, block, calls: [{ target: factory, abi: clFactoryAbi, functionName: "allPoolsLength" }] }))[0]);
  if (total === null) return null;

  const key = `${chainId}:${factory.toLowerCase()}`;
  const registry = factoryRegistry.get(key) ?? { pools: new Map<number, Address>(), gauges: new Map<Address, Address>(), checked: new Set<Address>(), recheckedAt: 0 };
  factoryRegistry.set(key, registry);

  const missing = Array.from({ length: Number(total) }, (_, i) => i).filter((i) => !registry.pools.has(i));
  for (let start = 0; start < missing.length; start += FACTORY_BATCH) {
    const indexes = missing.slice(start, start + FACTORY_BATCH);
    const results = await mc({ chainId, block, calls: indexes.map((i) => ({ target: factory, abi: clFactoryAbi, functionName: "allPools", args: [BigInt(i)] })) });
    results.forEach((r, i) => { if (r.status === "success") registry.pools.set(indexes[i], r.value as Address); });
  }
  let complete = registry.pools.size >= Number(total);

  // Pools never answered yet are asked now; gaugeless ones that already answered, periodically.
  const recheck = Date.now() - registry.recheckedAt >= GAUGE_RECHECK_MS;
  const gaugeless = [...registry.pools.values()].filter((pool) => !registry.gauges.has(pool) && (recheck || !registry.checked.has(pool)));
  if (recheck) registry.recheckedAt = Date.now();
  const gaugeResults = await mc({ chainId, block, calls: gaugeless.map((pool) => ({ target: pool, abi: poolGaugeAbi, functionName: "gauge" })) });
  gaugeResults.forEach((r, i) => {
    if (r.status !== "success") {
      complete = false;
      registry.checked.delete(gaugeless[i]);
      return;
    }
    registry.checked.add(gaugeless[i]);
    if (String(r.value).toLowerCase() !== ZERO_ADDRESS) registry.gauges.set(gaugeless[i], r.value as Address);
  });

  return { gauges: [...new Set(registry.gauges.values())], complete };
}

async function discoverGaugesFromVoter(input: { chainId: number; family: Family; block: bigint; mc: Multicall }) {
  if (!input.family.voter) return null;
  const { chainId, block, mc } = input;
  const voter = input.family.voter;
  const length = value<bigint>((await mc({ chainId, block, calls: [{ target: voter, abi: voterAbi, functionName: "length" }] }))[0]);
  if (length === null) return null;
  const poolResults = await mc({ chainId, block, calls: Array.from({ length: Number(length) }, (_, i) => ({ target: voter, abi: voterAbi, functionName: "pools", args: [BigInt(i)] })) });
  const pools = poolResults.flatMap((r) => (r.status === "success" ? [r.value as Address] : []));
  const gaugeResults = await mc({ chainId, block, calls: pools.map((pool) => ({ target: voter, abi: voterAbi, functionName: "gauges", args: [pool] })) });
  const gaugeList = gaugeResults.flatMap((r) => (r.status === "success" ? [r.value as Address] : []));
  // `nft()` reverting is expected: non-CL gauges do not implement it.
  const nfts = await mc({ chainId, block, calls: gaugeList.map((gauge) => ({ target: gauge, abi: clGaugeAbi, functionName: "nft" })) });
  return {
    gauges: gaugeList.filter((_, i) => String(value<string>(nfts[i])).toLowerCase() === input.family.npm.toLowerCase()),
    complete: pools.length === Number(length) && gaugeList.length === pools.length,
  };
}

export function clearGaugeCacheForTests() {
  factoryRegistry.clear();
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
  const positions: LivePosition[] = [];
  const reasonCodes = new Set<string>();
  const gaugeEmissions: LiveGaugeEmissions[] = [];

  for (const family of families(chainId)) {
    const tag = family.version;
    // 1. Unstaked: positions held by the wallet.
    const balance = value<bigint>((await mc({ chainId, block, calls: [{ target: family.npm, abi: npmAbi, functionName: "balanceOf", args: [wallet] }] }))[0]);
    if (balance === null) { reasonCodes.add(`wallet_enumeration_unavailable:${tag}`); continue; }
    const count = Number(balance > BigInt(max) ? BigInt(max) : balance);
    if (balance > BigInt(max)) reasonCodes.add(`enumeration_limit_reached:${tag}`);
    const walletIds = (await mc({ chainId, block, calls: Array.from({ length: count }, (_, i) => ({ target: family.npm, abi: npmAbi, functionName: "tokenOfOwnerByIndex", args: [wallet, BigInt(i)] })) }))
      .flatMap((r) => (r.status === "success" ? [r.value as bigint] : []));
    if (walletIds.length < count) reasonCodes.add(`wallet_enumeration_incomplete:${tag}`);

    // 2. Staked: gauge.stakedValues(wallet) over the family's CL gauges.
    const stakedByGauge = new Map<bigint, Address>();
    const discovery = await discoverClGauges({ chainId, family, block, mc });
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
    if (all.length === 0) continue;

    // 3. Position data + pool addresses.
    const factory = value<Address>((await mc({ chainId, block, calls: [{ target: family.npm, abi: npmAbi, functionName: "factory" }] }))[0]);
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

    const poolState = new Map<Address, { sqrt: bigint; tick: number; fg0: bigint; fg1: bigint }>();
    const stateCalls = pools.flatMap((pool) => [
      { target: pool, abi: clPoolAbi, functionName: "slot0" },
      { target: pool, abi: clPoolAbi, functionName: "feeGrowthGlobal0X128" },
      { target: pool, abi: clPoolAbi, functionName: "feeGrowthGlobal1X128" },
    ]);
    const stateResults = await mc({ chainId, block, calls: stateCalls });
    pools.forEach((pool, i) => {
      const slot0 = value<readonly [bigint, number]>(stateResults[i * 3]);
      const fg0 = value<bigint>(stateResults[i * 3 + 1]);
      const fg1 = value<bigint>(stateResults[i * 3 + 2]);
      if (slot0 && fg0 !== null && fg1 !== null) poolState.set(pool, { sqrt: slot0[0], tick: Number(slot0[1]), fg0, fg1 });
    });

    // 4. Per-position: ticks (unstaked fees) and earned (staked emissions).
    const earnedCalls: Array<{ key: string; call: Parameters<Multicall>[0]["calls"][number] }> = [];
    const gaugeLevelCalls = new Map<Address, Parameters<Multicall>[0]["calls"][number]>();
    for (const p of readable) {
      const pool = poolByKey.get(`${p.raw[2]}:${p.raw[3]}:${p.raw[4]}`);
      if (!pool) continue;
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
    const rewardTokens = new Map(stakedGauges.map((gauge, i) => [gauge, value<Address>(rewardResults[i])]));
    const sharedGauges = new Set<Address>();

    for (const p of readable) {
      const [, , token0, token1, tickSpacing, tickLower, tickUpper, liquidity, fgi0Last, fgi1Last, owed0, owed1] = p.raw as [bigint, string, Address, Address, number, number, number, bigint, bigint, bigint, bigint, bigint];
      const pool = poolByKey.get(`${token0}:${token1}:${tickSpacing}`) ?? null;
      const state = pool ? poolState.get(pool) : undefined;
      const codes: string[] = [];
      if (!pool) codes.push("pool_unresolved");
      else if (!state) codes.push("pool_state_unavailable");

      const amounts = state ? getAmountsForLiquidity({ sqrtRatioX96: state.sqrt, tickLower: Number(tickLower), tickUpper: Number(tickUpper), liquidity }) : null;
      let pendingFees: LivePosition["pendingFees"] = null;
      if (!p.gauge && liquidity > 0n) {
        pendingFees = await simulatePendingFees({ chainId, block, owner: wallet, positionManager: family.npm, tokenId: p.id, tickLower: Number(tickLower), tickUpper: Number(tickUpper), sqrtRatioX96: state?.sqrt ?? null, rpc: input.rpc ?? alchemyRpc });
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
        amount0: amounts ? amounts.amount0.toString() : null, amount1: amounts ? amounts.amount1.toString() : null,
        inRange: state ? isInRange(state.tick, Number(tickLower), Number(tickUpper)) : null,
        closed: liquidity === 0n, pendingFees,
        pendingEmissionsRaw: earnedValue === null ? null : earnedValue.toString(), rewardToken, reasonCodes: codes,
      });
    }
  }

  return { positions, gaugeEmissions, coverage: reasonCodes.size === 0 ? "full" : "partial", reasonCodes: [...reasonCodes].sort() };
}
