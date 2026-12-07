import type { DepositSummaryView } from "@/server/deposits/deposits.types";

import type { LiveSnapshotResult } from "./snapshot";

export const LIVE_VALUE_OVERLAY_REASON = "live_current_value";
export const LIVE_VALUE_STALE_REASON = "live_value_stale";
export const LIVE_VALUE_UNAVAILABLE_REASON = "live_value_unavailable";

function withReason<T extends DepositSummaryView>(row: T, reason: string, partial: boolean): T {
  return {
    ...row,
    coverageStatus: partial ? "partial" : row.coverageStatus,
    coverageReasonCodes: row.coverageReasonCodes.includes(reason) ? row.coverageReasonCodes : [...row.coverageReasonCodes, reason],
  };
}

/** The persisted value kept as a fallback, dated with the last day the analysis covers. */
function persisted<T extends DepositSummaryView>(row: T): T {
  return { ...withReason(row, LIVE_VALUE_UNAVAILABLE_REASON, true), currentValueAsOf: row.coveredEndDayUtc };
}

/**
 * Overlays current value and range onto open persisted rows, matched by the explicit deposit
 * identity `chainId:positionManager:tokenId` (token IDs repeat across position managers).
 * Only current state changes: capital, rewards, PnL and returns stay as the analysis accounted
 * them. A row whose live value cannot be shown keeps the persisted one, flagged with its date.
 */
export function applyLiveDepositValues<T extends DepositSummaryView>(rows: T[], result: LiveSnapshotResult | null): T[] {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  const stale = result?.status === "stale";
  const byDepositId = new Map(
    (snapshot?.positions ?? [])
      .filter((position) => !position.closed)
      .map((position) => [`${position.chainId}:${position.positionManager.toLowerCase()}:${position.tokenId}`, position]),
  );

  return rows.map((row) => {
    if (row.status === "closed") return row;
    const live = byDepositId.get(row.depositId.toLowerCase());
    if (!snapshot || !live) return persisted(row);

    const ranged: T = live.inRange === null
      ? row
      : { ...row, isInRange: live.inRange, status: live.inRange ? "open_active" : "open_out_of_range" };

    const principalUsd = live.valuation.principalUsd;
    if (principalUsd === null) return persisted(ranged);

    return {
      ...withReason(ranged, stale ? LIVE_VALUE_STALE_REASON : LIVE_VALUE_OVERLAY_REASON, stale),
      currentValueUsd: principalUsd,
      currentValueAsOf: snapshot.capturedAt,
    };
  });
}
