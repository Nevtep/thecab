import type { DepositSummaryView } from "@/server/deposits/deposits.types";

import type { LiveSnapshot } from "./snapshot";

export const LIVE_VALUE_OVERLAY_REASON = "live_current_value";

/**
 * Overlays the live principal value and range flag onto persisted deposit rows.
 * Only rows whose explicit tokenId matches a live, open position are touched, and
 * only when every price needed for the principal is available. History and
 * accounting fields (opened value, rewards, realized PnL) stay as persisted.
 */
export function applyLiveDepositValues(rows: DepositSummaryView[], snapshot: LiveSnapshot): DepositSummaryView[] {
  const byTokenId = new Map(
    snapshot.positions.filter((position) => !position.closed).map((position) => [position.tokenId, position]),
  );

  return rows.map((row) => {
    if (row.status === "closed" || !row.tokenId) return row;
    const live = byTokenId.get(row.tokenId);
    const principalUsd = live?.valuation.principalUsd ?? null;
    if (!live || principalUsd === null) return row;

    const delta = principalUsd - row.currentValueUsd;
    return {
      ...row,
      currentValueUsd: principalUsd,
      unrealizedPnlUsd: row.unrealizedPnlUsd + delta,
      totalReturnUsd: row.totalReturnUsd + delta,
      isInRange: live.inRange ?? row.isInRange,
      coverageReasonCodes: row.coverageReasonCodes.includes(LIVE_VALUE_OVERLAY_REASON)
        ? row.coverageReasonCodes
        : [...row.coverageReasonCodes, LIVE_VALUE_OVERLAY_REASON],
    };
  });
}
