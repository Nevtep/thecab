import { readEngineV2SurfaceRows } from "@/server/analysis/engine-v2/materializers";
import {
  applyAeroBreakEven,
  liveAeroPrice,
  portfolioAeroBreakEven,
  type EarnedAeroSummary,
  type PortfolioAeroBreakEvenView,
} from "@/server/deposits/aeroBreakEven";
import { applyLivePositionBreakEven } from "@/server/deposits/assetPrices";
import { findDepositSummaries } from "@/server/deposits/deposits.repository";
import { aggregateAssetBreakEven } from "@/server/deposits/positionBreakEven";
import { applyLiveDepositValues } from "@/server/live/overlay";
import { pendingContext } from "@/server/live/pending";
import { getLiveSnapshot } from "@/server/live/snapshot";

export type PortfolioAeroBreakEvenResponse = { aeroBreakEven: PortfolioAeroBreakEvenView | null };

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The `earned_aero` row of the portfolio read model; null when no analysis stored one. */
export function toEarnedAeroSummary(rows: Array<Record<string, unknown>> | null): EarnedAeroSummary | null {
  const row = rows?.find((item) => isNumber(item.claimedAero) && isNumber(item.heldAero));
  if (!row) return null;
  const amount = (key: keyof EarnedAeroSummary) => (isNumber(row[key]) ? (row[key] as number) : 0);
  return {
    claimedAero: amount("claimedAero"),
    heldAero: amount("heldAero"),
    soldAero: amount("soldAero"),
    soldProceedsUsd: amount("soldProceedsUsd"),
    unpricedSoldAero: amount("unpricedSoldAero"),
    lockedAero: amount("lockedAero"),
    lockUnresolvedAero: amount("lockUnresolvedAero"),
    sentAero: amount("sentAero"),
    bridgedAero: amount("bridgedAero"),
    unclassifiedAero: amount("unclassifiedAero"),
    reasonCodes: Array.isArray(row.reasonCodes) ? row.reasonCodes.filter((code): code is string => typeof code === "string") : [],
  };
}

/**
 * Wallet-wide AERO break-even for the Overview (spec 018 FR-011, FR-012): history from the read
 * models, current state (value, pending AERO, AERO price) from the shared live read.
 */
export async function getPortfolioAeroBreakEven(input: { chainId: number; walletAddress: string }): Promise<PortfolioAeroBreakEvenResponse> {
  const [rows, earnedRows, liveSnapshot] = await Promise.all([
    findDepositSummaries(input),
    readEngineV2SurfaceRows<Record<string, unknown>>({ chainId: input.chainId, walletAddress: input.walletAddress, surface: "portfolio" }),
    getLiveSnapshot(input).catch(() => null),
  ]);
  const { metadata } = await pendingContext(liveSnapshot, input.chainId);
  const withAero = applyAeroBreakEven(applyLiveDepositValues(rows, liveSnapshot), { result: liveSnapshot, chainId: input.chainId, metadata });
  const view = portfolioAeroBreakEven({
    blocks: withAero.map((row) => row.aeroBreakEven),
    earned: toEarnedAeroSummary(earnedRows),
    price: liveAeroPrice(liveSnapshot, input.chainId),
  });
  if (!view) return { aeroBreakEven: null };
  // FR-014 over the closed deposits only: an open one has no asset break-even to leave out.
  const closed = (await applyLivePositionBreakEven(withAero.filter((row) => row.status === "closed"), { result: liveSnapshot, chainId: input.chainId }))
    .map((row) => row.assetBreakEven);
  return { aeroBreakEven: { ...view, assetBreakEven: aggregateAssetBreakEven(closed, input.chainId) } };
}
