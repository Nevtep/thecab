type PoolReturnRow = {
  totalRewardsUsd: number;
  capitalDaysUsd?: number | null;
  annualizedReturnPct: number | null;
};

/** Annualized reward return of several pools: all rewards over all capital-days. */
export function weightedPoolReturnPct(rows: PoolReturnRow[]) {
  let rewardsUsd = 0;
  let capitalDaysUsd = 0;
  for (const row of rows) {
    if (row.annualizedReturnPct === null || !row.capitalDaysUsd) continue;
    rewardsUsd += row.totalRewardsUsd;
    capitalDaysUsd += row.capitalDaysUsd;
  }
  return capitalDaysUsd > 0 ? (rewardsUsd / capitalDaysUsd) * 365 * 100 : null;
}
