/**
 * Live state a rebalance plan is built from (fase 8, F8-T4): the position, its pool, the gauge read from
 * `pool.gauge()` and validated with `gauge.pool()` and `gauge.nft()`, the early-unstake penalty window, and the
 * wallet's balances and permissions for the Metarouter. Read at one block, through the live multicall reader.
 * Anything that cannot be read is an error, never a default.
 */
import type { Abi, Address } from "viem";

import { getRebalanceChain } from "@/chains/rebalance";
import type { LiveCall, LiveCallResult } from "@/server/live/multicall";

import {
  rebalanceClFactoryAbi,
  rebalanceErc20Abi,
  rebalanceGaugeAbi,
  rebalanceGaugeFactoryAbi,
  rebalanceNpmAbi,
  rebalancePoolAbi,
} from "./abis";

const ZERO = "0x0000000000000000000000000000000000000000";

export type RebalanceToken = {
  address: string;
  symbol: string;
  decimals: number;
  walletBalance: bigint;
  allowanceToRouter: bigint;
};

export type RebalanceState = {
  status: "ok";
  chainId: number;
  block: bigint;
  walletAddress: string;
  position: {
    tokenId: bigint;
    staked: boolean;
    liquidity: bigint;
    tickLower: number;
    tickUpper: number;
    tokensOwed0: bigint;
    tokensOwed1: bigint;
    /** The Metarouter may take the unstaked NFT (`getApproved` or `isApprovedForAll`). */
    positionApproved: boolean;
  };
  pool: {
    address: string;
    token0: RebalanceToken;
    token1: RebalanceToken;
    tickSpacing: number;
    feePips: number;
    sqrtPriceX96: bigint;
    tick: number;
    liquidity: bigint;
  };
  /** Null when the pool has no gauge or the gauge does not point back to this pool and position manager. */
  gauge: {
    address: string;
    /** The Metarouter may withdraw the wallet's staked positions (`isApprovedForAll`). */
    routerApproved: boolean;
    /**
     * `approvedForClaim(wallet, router)`: when true, withdrawing through the router pays the position's fees and
     * AERO to the router instead of the wallet (Gauge.withdrawFrom).
     */
    claimApproved: boolean;
    /** Estimate from `earned(wallet, [tokenId])`; null when the gauge does not answer it. */
    pendingEmissions: bigint | null;
    penalty: { active: boolean; blocksLeft: bigint };
  } | null;
};

export type RebalanceStateError = {
  status: "error";
  code: "UNSUPPORTED_CHAIN" | "POSITION_UNAVAILABLE" | "NOT_OWNER" | "POOL_UNAVAILABLE" | "GAUGE_UNVERIFIED" | "GAUGE_UNREADABLE" | "PENALTY_UNREADABLE";
};

export type ReadCalls = (calls: LiveCall[]) => Promise<LiveCallResult[]>;

const same = (left: unknown, right: string) => String(left).toLowerCase() === right.toLowerCase();
const call = (target: string, abi: Abi, functionName: string, args?: readonly unknown[]): LiveCall => ({
  target: target as Address,
  abi,
  functionName,
  ...(args ? { args } : {}),
});

function values(results: LiveCallResult[]) {
  return results.map((result) => (result.status === "success" ? result.value : undefined));
}

export async function readRebalanceState(
  input: { chainId: number; walletAddress: string; tokenId: bigint; block: bigint },
  deps: { read: ReadCalls },
): Promise<RebalanceState | RebalanceStateError> {
  const chain = getRebalanceChain(input.chainId);
  if (!chain) return { status: "error", code: "UNSUPPORTED_CHAIN" };
  const wallet = input.walletAddress.toLowerCase();
  const router = chain.metarouter;
  const npm = chain.positionManager;
  const npmAbi = rebalanceNpmAbi as Abi;

  const [positionValue, owner, approved, approvedForAll] = values(await deps.read([
    call(npm, npmAbi, "positions", [input.tokenId]),
    call(npm, npmAbi, "ownerOf", [input.tokenId]),
    call(npm, npmAbi, "getApproved", [input.tokenId]),
    call(npm, npmAbi, "isApprovedForAll", [wallet, router]),
  ]));
  if (!Array.isArray(positionValue) || typeof owner !== "string") return { status: "error", code: "POSITION_UNAVAILABLE" };
  const [, , token0, token1, tickSpacing, tickLower, tickUpper, liquidity, , , tokensOwed0, tokensOwed1] = positionValue as [
    bigint, string, string, string, number, number, number, bigint, bigint, bigint, bigint, bigint,
  ];

  const erc20 = rebalanceErc20Abi as Abi;
  const tokenCalls = (token: string) => [
    call(token, erc20, "symbol"),
    call(token, erc20, "decimals"),
    call(token, erc20, "balanceOf", [wallet]),
    call(token, erc20, "allowance", [wallet, router]),
  ];
  const second = values(await deps.read([
    call(chain.clFactory, rebalanceClFactoryAbi as Abi, "getPool", [token0, token1, tickSpacing]),
    ...tokenCalls(token0),
    ...tokenCalls(token1),
  ]));
  const poolAddress = second[0];
  if (typeof poolAddress !== "string" || same(poolAddress, ZERO)) return { status: "error", code: "POOL_UNAVAILABLE" };
  const toToken = (address: string, offset: number): RebalanceToken | null => {
    const [symbol, decimals, balance, allowance] = second.slice(offset, offset + 4);
    if (typeof decimals !== "number" || typeof balance !== "bigint" || typeof allowance !== "bigint") return null;
    return { address: address.toLowerCase(), symbol: typeof symbol === "string" ? symbol : "?", decimals, walletBalance: balance, allowanceToRouter: allowance };
  };
  const tokenInfo0 = toToken(token0, 1);
  const tokenInfo1 = toToken(token1, 5);
  if (!tokenInfo0 || !tokenInfo1) return { status: "error", code: "POOL_UNAVAILABLE" };

  const poolAbi = rebalancePoolAbi as Abi;
  const [slot0, poolLiquidity, fee, gaugeAddress] = values(await deps.read([
    call(poolAddress, poolAbi, "slot0"),
    call(poolAddress, poolAbi, "liquidity"),
    call(poolAddress, poolAbi, "fee"),
    call(poolAddress, poolAbi, "gauge"),
  ]));
  if (!Array.isArray(slot0) || typeof poolLiquidity !== "bigint" || typeof fee !== "number") return { status: "error", code: "POOL_UNAVAILABLE" };

  let gauge: RebalanceState["gauge"] = null;
  const ownedByWallet = same(owner, wallet);
  const hasGauge = typeof gaugeAddress === "string" && !same(gaugeAddress, ZERO);
  if (hasGauge) {
    const gaugeAbi = rebalanceGaugeAbi as Abi;
    const [gaugePool, gaugeNft, gaugeFactory, stakedContains, depositBlock, routerApproved, earned, claimApproved] = values(await deps.read([
      call(gaugeAddress, gaugeAbi, "pool"),
      call(gaugeAddress, gaugeAbi, "nft"),
      call(gaugeAddress, gaugeAbi, "gaugeFactory"),
      call(gaugeAddress, gaugeAbi, "stakedContains", [wallet, input.tokenId]),
      call(gaugeAddress, gaugeAbi, "depositBlock", [input.tokenId]),
      call(gaugeAddress, gaugeAbi, "isApprovedForAll", [wallet, router]),
      call(gaugeAddress, gaugeAbi, "earned", [wallet, [input.tokenId]]),
      call(gaugeAddress, gaugeAbi, "approvedForClaim", [wallet, router]),
    ]));
    const verified = same(gaugePool, poolAddress) && same(gaugeNft, npm);
    const stakedHere = same(owner, gaugeAddress);
    if (!verified) {
      if (stakedHere) return { status: "error", code: "GAUGE_UNVERIFIED" };
    } else {
      if (stakedHere && stakedContains !== true) return { status: "error", code: "NOT_OWNER" };
      if (stakedHere && typeof claimApproved !== "boolean") return { status: "error", code: "GAUGE_UNREADABLE" };
      let penalty = { active: false, blocksLeft: 0n };
      if (stakedHere) {
        const [config] = values(await deps.read([
          call(String(gaugeFactory), rebalanceGaugeFactoryAbi as Abi, "effectivePenaltyConfig", [gaugeAddress]),
        ]));
        const { minStakeBlocks, penaltyRate } = (config ?? {}) as { minStakeBlocks?: bigint; penaltyRate?: bigint };
        if (typeof minStakeBlocks !== "bigint" || typeof penaltyRate !== "bigint" || typeof depositBlock !== "bigint") {
          return { status: "error", code: "PENALTY_UNREADABLE" };
        }
        // CLGauge `_applyPenalty`: rate > 0, window > 0 and block < depositBlock + minStakeBlocks.
        const end = depositBlock + minStakeBlocks;
        const active = penaltyRate > 0n && minStakeBlocks > 0n && input.block < end;
        penalty = { active, blocksLeft: active ? end - input.block : 0n };
      }
      gauge = {
        address: String(gaugeAddress).toLowerCase(),
        routerApproved: routerApproved === true,
        claimApproved: claimApproved === true,
        pendingEmissions: stakedHere && typeof earned === "bigint" ? earned : null,
        penalty,
      };
    }
  }

  const staked = gauge !== null && same(owner, gauge.address);
  if (!ownedByWallet && !staked) return { status: "error", code: "NOT_OWNER" };

  const [sqrtPriceX96, tick] = slot0 as [bigint, number];
  return {
    status: "ok",
    chainId: input.chainId,
    block: input.block,
    walletAddress: wallet,
    position: {
      tokenId: input.tokenId,
      staked,
      liquidity,
      tickLower,
      tickUpper,
      tokensOwed0,
      tokensOwed1,
      positionApproved: same(approved, router) || approvedForAll === true,
    },
    pool: {
      address: poolAddress.toLowerCase(),
      token0: tokenInfo0,
      token1: tokenInfo1,
      tickSpacing,
      feePips: fee,
      sqrtPriceX96,
      tick,
      liquidity: poolLiquidity,
    },
    gauge,
  };
}
