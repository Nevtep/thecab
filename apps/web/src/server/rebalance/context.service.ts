/**
 * Data the rebalance panel opens with (fase 8, F8-T5): the live state of the position, the pool's liquidity around
 * the price and the pool price history from the stored daily prices. Read only.
 */
import { liquidityProfile, pairPriceHistory, segmentStart, type LiquiditySegment, type PricePoint } from "@/rebalance/chartData";

import type { RebalanceState, RebalanceStateError } from "./state";

/** Spacings read on each side of the current price for the liquidity chart. */
export const PROFILE_SEGMENTS = 60;
const HISTORY_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export type RebalanceContext = {
  status: "ok";
  state: RebalanceState;
  /** Null when any tick of the window could not be read. */
  liquidity: LiquiditySegment[] | null;
  priceHistory: PricePoint[];
};

export type ContextDeps = {
  readState: (input: { chainId: number; walletAddress: string; tokenId: bigint }) => Promise<RebalanceState | RebalanceStateError>;
  readTicks: (input: { chainId: number; pool: string; block: bigint; ticks: number[] }) => Promise<Map<number, bigint> | null>;
  readPrices: (input: { chainId: number; tokenAddresses: string[]; startAt: Date; endAt: Date }) => Promise<Array<{ tokenAddress: string; pricedAt: Date; priceUsd: string }>>;
  now: () => Date;
};

export async function readRebalanceContext(
  input: { chainId: number; walletAddress: string; tokenId: bigint },
  deps: ContextDeps,
): Promise<RebalanceContext | RebalanceStateError> {
  const state = await deps.readState(input);
  if (state.status !== "ok") return state;
  const { pool } = state;
  const start = segmentStart(pool.tick, pool.tickSpacing);
  // Edges crossed walking out: start - (n-1)·s … start + n·s.
  const ticks = Array.from({ length: 2 * PROFILE_SEGMENTS }, (_, index) => start + (index - PROFILE_SEGMENTS + 1) * pool.tickSpacing);
  const endAt = deps.now();
  const [nets, prices] = await Promise.all([
    deps.readTicks({ chainId: state.chainId, pool: pool.address, block: state.block, ticks }),
    deps.readPrices({ chainId: state.chainId, tokenAddresses: [pool.token0.address, pool.token1.address], startAt: new Date(endAt.getTime() - HISTORY_DAYS * DAY_MS), endAt }),
  ]);
  const liquidity = nets && liquidityProfile({
    tick: pool.tick,
    tickSpacing: pool.tickSpacing,
    liquidity: pool.liquidity,
    segments: PROFILE_SEGMENTS,
    liquidityNet: (tick) => nets.get(tick) ?? 0n,
  });
  const priceHistory = pairPriceHistory(
    prices.filter((row) => row.tokenAddress === pool.token0.address),
    prices.filter((row) => row.tokenAddress === pool.token1.address),
  );
  return { status: "ok", state, liquidity, priceHistory };
}
