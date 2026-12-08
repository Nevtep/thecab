import { weightedPoolReturnPct } from "./poolReturn";
import type { PoolsListResponse } from "./pools.types";

type SummaryRow = Parameters<typeof weightedPoolReturnPct>[0][number] & {
  status: string;
  isInRange: boolean | null;
  currentAttributedValueUsd: number;
  totalRewardsUsd: number;
  coverageStatus: PoolsListResponse["summary"]["coverageStatus"];
  coverageReasonCodes: string[];
};

/** Screen KPIs. A pool has a position while it is open, whether or not it is in range. */
export function summarizePools(rows: SummaryRow[]): Omit<PoolsListResponse["summary"], "series"> {
  const open = rows.filter((row) => row.status === "active" || row.status === "inactive");
  const has = (status: SummaryRow["coverageStatus"]) => rows.some((row) => row.coverageStatus === status);

  return {
    poolCount: rows.length,
    activePoolCount: open.length,
    activeInRangePoolCount: open.filter((row) => row.isInRange === true).length,
    currentAttributedValueUsd: rows.reduce((sum, row) => sum + row.currentAttributedValueUsd, 0),
    totalRewardsUsd: rows.reduce((sum, row) => sum + row.totalRewardsUsd, 0),
    weightedAnnualizedReturnPct: weightedPoolReturnPct(rows),
    coverageStatus: has("partial") ? "partial" : has("share_level") ? "share_level" : has("full") ? "full" : "unknown",
    coverageReasonCodes: [...new Set(rows.flatMap((row) => row.coverageReasonCodes))],
  };
}
