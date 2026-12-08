type PoolReturnRow = {
  capitalDaysUsd?: number | null;
  annualizedReturnPct: number | null;
};

/** Annualized reward return of several pools: each pool's own return weighted by its capital-days. */
export function weightedPoolReturnPct(rows: PoolReturnRow[]) {
  let weighted = 0;
  let capitalDaysUsd = 0;
  for (const row of rows) {
    if (row.annualizedReturnPct === null || !row.capitalDaysUsd) continue;
    weighted += row.annualizedReturnPct * row.capitalDaysUsd;
    capitalDaysUsd += row.capitalDaysUsd;
  }
  return capitalDaysUsd > 0 ? weighted / capitalDaysUsd : null;
}
