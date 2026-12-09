import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { weightedPoolReturnPct } from "./poolReturn";
import type { PoolsListResponse } from "./pools.types";

type SummaryRow = Parameters<typeof weightedPoolReturnPct>[0][number] & {
  status: string;
  isInRange: boolean | null;
  currentAttributedValueUsd: number;
  totalRewardsUsd: number;
  coverageStatus: PoolsListResponse["summary"]["coverageStatus"];
  coverageReasonCodes: string[];
  impermanentLossUsd?: number | null;
};

/** Screen KPIs. A pool has a position while it is open, whether or not it is in range. */
export function summarizePools(rows: SummaryRow[]): Omit<PoolsListResponse["summary"], "series"> {
  const open = rows.filter((row) => row.status === "active" || row.status === "inactive");
  const has = (status: SummaryRow["coverageStatus"]) => rows.some((row) => row.coverageStatus === status);

  // A total over only some of the open pools would read as the whole portfolio's.
  const impermanent = open.map((row) => row.impermanentLossUsd ?? null);

  return {
    impermanentLossUsd: impermanent.length > 0 && impermanent.every((value) => value !== null)
      ? sumUsd(impermanent.map((value) => value!))
      : null,
    poolCount: rows.length,
    activePoolCount: open.length,
    activeInRangePoolCount: open.filter((row) => row.isInRange === true).length,
    currentAttributedValueUsd: sumUsd(rows.map((row) => row.currentAttributedValueUsd)),
    totalRewardsUsd: sumUsd(rows.map((row) => row.totalRewardsUsd)),
    weightedAnnualizedReturnPct: weightedPoolReturnPct(rows),
    coverageStatus: has("partial") ? "partial" : has("share_level") ? "share_level" : has("full") ? "full" : "unknown",
    coverageReasonCodes: [...new Set(rows.flatMap((row) => row.coverageReasonCodes))],
  };
}

/** What the value column shows: a closed pool with nothing left is described by its average capital. */
export function displayedPoolValueUsd(pool: { status: string; currentAttributedValueUsd: number; averageCapitalUsd?: number | null }) {
  return pool.status === "closed" && !(pool.currentAttributedValueUsd > 0) && pool.averageCapitalUsd != null
    ? pool.averageCapitalUsd
    : pool.currentAttributedValueUsd;
}
