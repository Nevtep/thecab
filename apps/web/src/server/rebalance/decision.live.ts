/**
 * Current state of one position for the read-only decision surfaces (spec 020), taken from the shared cached
 * live snapshot (AGENTS.md amendment 2026-12-06): 45 s cache, last-good fallback with its age. The uncached
 * phase 8 reader stays reserved for building and signing a rebalance.
 */
import type { LiveSnapshotResult } from "@/server/live/snapshot";

const QUOTE_REASONS = { unavailable: "quote_price_unavailable", stale: "quote_price_stale" } as const;

export type DepositIdentity = { chainId: number; positionManager: string; tokenId: string };

export type LiveDecisionPosition = {
  live: { source: "live" | "cache" | "last_good"; ageSeconds: number; blockNumber: string; capturedAt: string };
  positionManager: string;
  tokenId: string;
  poolAddress: string;
  token0: { address: string; decimals: number };
  token1: { address: string; decimals: number };
  tickSpacing: number;
  feePips: number;
  sqrtPriceX96: bigint;
  tick: number;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
};

export type LivePositionError = { status: "error"; code: "LIVE_STATE_UNAVAILABLE" | "POSITION_UNAVAILABLE" };

/** A concentrated deposit is identified as `chainId:positionManager:tokenId` (engine deposit identity). */
export function parseDepositIdentity(depositId: string): DepositIdentity | null {
  const match = /^(\d+):(0x[0-9a-fA-F]{40}):(\d+)$/.exec(depositId);
  return match ? { chainId: Number(match[1]), positionManager: match[2]!.toLowerCase(), tokenId: match[3]! } : null;
}

/**
 * The live position with the complete identity: chain, position manager and token ID (token IDs repeat across
 * managers). Missing pool state, fee, price or decimals leave it unavailable, never defaulted.
 */
export function livePositionFor(result: LiveSnapshotResult, identity: DepositIdentity): LiveDecisionPosition | LivePositionError {
  if (result.status === "unavailable") return { status: "error", code: "LIVE_STATE_UNAVAILABLE" };
  const { snapshot } = result;
  const position = snapshot.positions.find((candidate) => candidate.chainId === identity.chainId
    && candidate.positionManager.toLowerCase() === identity.positionManager
    && candidate.tokenId === identity.tokenId);
  const decimals = (address: string) => snapshot.tokenInfo?.[address.toLowerCase()]?.decimals ?? null;
  if (!position || position.closed || !position.pool || position.currentTick === null) return { status: "error", code: "POSITION_UNAVAILABLE" };
  const decimals0 = decimals(position.token0);
  const decimals1 = decimals(position.token1);
  if (!position.sqrtPriceX96 || typeof position.feePips !== "number" || decimals0 === null || decimals1 === null) {
    return { status: "error", code: "POSITION_UNAVAILABLE" };
  }
  return {
    live: { source: result.source, ageSeconds: result.ageSeconds, blockNumber: snapshot.blockNumber, capturedAt: snapshot.capturedAt },
    positionManager: position.positionManager.toLowerCase(),
    tokenId: position.tokenId,
    poolAddress: position.pool.toLowerCase(),
    token0: { address: position.token0.toLowerCase(), decimals: decimals0 },
    token1: { address: position.token1.toLowerCase(), decimals: decimals1 },
    tickSpacing: position.tickSpacing,
    feePips: position.feePips,
    sqrtPriceX96: BigInt(position.sqrtPriceX96),
    tick: position.currentTick,
    tickLower: position.tickLower,
    tickUpper: position.tickUpper,
    liquidity: BigInt(position.liquidity),
  };
}

/** A token's USD price from a fresh live read only; a stale copy or a missing price is never used. */
export function liveTokenUsd(result: LiveSnapshotResult | null, tokenAddress: string) {
  if (!result || result.status === "unavailable") return { usd: null, reasonCodes: [QUOTE_REASONS.unavailable] };
  if (result.status === "stale") return { usd: null, reasonCodes: [QUOTE_REASONS.stale] };
  const price = result.snapshot.tokenInfo?.[tokenAddress.toLowerCase()]?.price?.usd ?? null;
  return typeof price === "number" && Number.isFinite(price) && price > 0
    ? { usd: price, reasonCodes: [] }
    : { usd: null, reasonCodes: [QUOTE_REASONS.unavailable] };
}
