type CollectedReward = {
  rewardType?: string | null;
  owner: { status: string };
  usdValueAtClaim: string | number | null;
};

/** Collected value split by what was collected. Pending amounts are never part of it. */
export function collectedByKind(rows: CollectedReward[]) {
  const totals = { emissionsUsd: 0, tradingFeesUsd: 0, governanceUsd: 0 };
  for (const row of rows) {
    const valueUsd = Number(row.usdValueAtClaim ?? 0);
    if (!Number.isFinite(valueUsd)) continue;
    if (row.owner.status === "governance") totals.governanceUsd += valueUsd;
    else if (row.rewardType?.includes("fee")) totals.tradingFeesUsd += valueUsd;
    else totals.emissionsUsd += valueUsd;
  }
  return totals;
}
