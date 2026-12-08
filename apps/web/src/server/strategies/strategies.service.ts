import { toMoneyValue, withDeltaMoney } from "@/server/money/money-value";
import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { readableAnalysisStatus } from "@/analysis/analysisStatus";
import { readAnalysisStatusContext } from "@/server/analysis/analysis-run.repository";
import { projectAnalysisStatus } from "@/server/analysis/status-projection";
import { applyLiveStrategyValues } from "@/server/live/overlay";
import { getLiveSnapshot } from "@/server/live/snapshot";
import {
  findAvailableStrategyPools,
  findStrategyDetail,
  findStrategyExposures,
  findStrategySummaries,
} from "@/server/strategies/strategies.repository";
import type {
  StrategiesListRequest,
  StrategiesListResponse,
  StrategyDetailResponse,
  StrategyDetailRequest,
  StrategyDetailView,
  StrategySummaryView,
} from "@/server/strategies/strategies.types";

async function assertStrategiesAccessible(input: { walletAddress: string; chainId: number }) {
  const { run, freshness, slices } = await readAnalysisStatusContext(input);
  const failedSlices = slices.filter((slice) => slice.status === "failed").length;
  const lastSuccessfulRunAt = freshness?.lastAnalyzedAt ?? run?.completedAt ?? null;
  const projected = projectAnalysisStatus({
    latestRunStatus: run?.status ?? null,
    lastSuccessfulRunAt,
    coverageReasons: run?.coverageReasonsJson ?? [],
    failedSliceCount: failedSlices,
  });

  const readable = readableAnalysisStatus({ status: projected.status, lastSuccessfulRunAt });

  if (readable !== "ready" && readable !== "stale") {
    throw new Error("STRATEGIES_REQUEST_FAILED:ANALYSIS_NOT_READY");
  }

  return { analysisStatus: readable };
}

function combineCoverage(items: StrategySummaryView[]) {
  let coverageStatus: StrategySummaryView["coverageStatus"] = "full";
  const reasons = new Set<string>();

  for (const item of items) {
    for (const code of item.coverageReasonCodes) reasons.add(code);
    if (item.coverageStatus === "unknown") {
      coverageStatus = "unknown";
    } else if (item.coverageStatus === "partial" && coverageStatus !== "unknown") {
      coverageStatus = "partial";
    } else if (item.coverageStatus === "share_level" && coverageStatus === "full") {
      coverageStatus = "share_level";
    }
  }

  if (items.some((item) => item.coverageStatus !== coverageStatus)) {
    reasons.add("mixedCoverageAggregate");
  }

  return { coverageStatus, coverageReasonCodes: Array.from(reasons) };
}

function createDetailShell(summary: StrategySummaryView): StrategyDetailView {
  return {
    ...summary,
    wrapperAddress: null,
    stakingRewardsAddress: null,
    externalStrategyPositionReference: null,
    externalStrategyPositionReferenceStatus: "unresolved",
    sharesReceivedRaw: summary.currentSharesRaw,
    sharesRedeemedRaw: "0",
    resolvedRewardCount: 0,
    unresolvedRewardCount: 0,
    history: [],
    rewards: [],
    lifecycle: [],
    coverageNote: {
      status: summary.coverageStatus,
      titleKey: `strategies:coverageNote.${summary.coverageStatus}.title`,
      bodyKey: `strategies:coverageNote.${summary.coverageStatus}.body`,
      reasonCodes: summary.coverageReasonCodes,
    },
  };
}

/** A closed strategy holds nothing now; its exit amount stays in `closeValueUsd`. */
export function withoutCurrentValueWhenClosed<T extends {
  status: string;
  currentEstimatedValueUsd: number | null;
  displayValueUsd?: number | null;
}>(rows: T[]): T[] {
  return rows.map((row) => row.status === "closed" ? { ...row, currentEstimatedValueUsd: null, displayValueUsd: null } : row);
}

export function buildStrategiesListResponse(input: {
  walletAddress: string;
  chainId: number;
  analysisStatus: "ready" | "stale";
  request: StrategiesListRequest;
  rows: StrategySummaryView[];
  kpiRows?: StrategySummaryView[];
  pageInfo?: {
    page: number;
    totalPages: number;
    totalItems: number;
  };
  selectedStrategy: StrategyDetailView | null;
  availablePools: Array<{ poolId: string; label: string }>;
}): StrategiesListResponse {
  const kpiRows = input.kpiRows ?? input.rows;
  const totalReturnValues = kpiRows
    .map((row) => row.totalReturnUsd)
    .filter((value): value is number => value !== null);
  const coverage = combineCoverage(kpiRows);
  const openRows = kpiRows.filter((row) => row.status !== "closed");
  // Only closed strategies means nothing is held now; no strategies at all means unknown.
  const currentStrategyValueUsd = openRows.length === 0
    ? kpiRows.length > 0 ? 0 : null
    : openRows.some((row) => row.currentEstimatedValueUsd !== null)
      ? sumUsd(openRows
        .filter((row) => row.status === "active").map((row) => (row.currentEstimatedValueUsd ?? 0)))
      : null;
  const selected: StrategyDetailView | null =
    input.selectedStrategy ??
    (input.rows.find((row) => row.strategyExposureId === input.request.selectedStrategyId)
      ? createDetailShell(input.rows.find((row) => row.strategyExposureId === input.request.selectedStrategyId) as StrategySummaryView)
      : input.rows[0]
        ? createDetailShell(input.rows[0])
        : null);

  return {
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus: input.analysisStatus,
    coveredRange: {
      startDayUtc: null,
      endDayUtc: null,
    },
    kpis: {
      currentStrategyValueUsd,
      activeStrategyCount: kpiRows.filter((row) => row.status === "active").length,
      totalClaimedRewardsUsd: sumUsd(kpiRows.map((row) => row.totalRewardsUsd)),
      totalReturnUsd: totalReturnValues.length > 0
        ? sumUsd(totalReturnValues.map((value) => value))
        : null,
      protocolCoveragePct: null,
      coverageStatus: coverage.coverageStatus,
      coverageReasonCodes: coverage.coverageReasonCodes,
      trends: {},
    },
    filters: {
      applied: {
        status: input.request.status,
        protocol: input.request.protocol,
        pool: input.request.poolId,
        coverage: input.request.coverage,
        returnSign: input.request.returnSign,
        search: input.request.search,
        sort: input.request.sort,
      },
      availablePools: input.availablePools,
    },
    page: {
      page: input.pageInfo?.page ?? input.request.page,
      pageSize: input.request.pageSize,
      totalPages: input.pageInfo?.totalPages ?? Math.max(1, Math.ceil(input.rows.length / input.request.pageSize)),
      totalItems: input.pageInfo?.totalItems ?? input.rows.length,
    },
    strategies: input.rows,
    totalStrategyCount: kpiRows.length,
    selectedStrategy: selected ? withStrategyMoney(selected) : null,
  };
}

export async function getStrategiesList(input: StrategiesListRequest) {
  const { analysisStatus } = await assertStrategiesAccessible(input);
  const liveSnapshot = await getLiveSnapshot({ chainId: input.chainId, walletAddress: input.walletAddress }).catch(() => null);
  const [listResult, availablePools] = await Promise.all([
    findStrategySummaries(input, (rows) => withoutCurrentValueWhenClosed(applyLiveStrategyValues(rows, liveSnapshot))),
    findAvailableStrategyPools(input),
  ]);
  const detail = listResult.selectedStrategyId
    ? await findStrategyDetail({
        walletAddress: input.walletAddress,
        chainId: input.chainId,
        strategyId: listResult.selectedStrategyId,
      })
    : null;
  // Current state comes from the overlaid row; history and accounting stay as persisted.
  const current = listResult.allItems.find((row) => row.strategyExposureId === detail?.strategyExposureId);
  // The note is rebuilt so it explains the overlaid coverage, not the persisted one.
  const selectedStrategy = detail && current ? { ...detail, ...current, coverageNote: buildCoverageNote(current) } : detail;

  return buildStrategiesListResponse({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus,
    request: input,
    rows: listResult.items,
    kpiRows: listResult.allItems,
    pageInfo: {
      page: listResult.page,
      totalPages: listResult.totalPages,
      totalItems: listResult.totalItems,
    },
    selectedStrategy,
    availablePools,
  });
}

function buildCoverageNote(strategy: Pick<StrategyDetailView, "coverageStatus" | "coverageReasonCodes">) {
  return {
    status: strategy.coverageStatus,
    titleKey: `strategies:coverageNote.${strategy.coverageStatus}.title`,
    bodyKey: `strategies:coverageNote.${strategy.coverageStatus}.body`,
    reasonCodes: strategy.coverageReasonCodes,
  };
}

/** The money shape every response with a strategy's history carries. */
function withStrategyMoney(strategy: StrategyDetailView): StrategyDetailView {
  return {
    ...strategy,
    rewards: strategy.rewards.map((reward) => ({
      ...reward,
      money: toMoneyValue({ amountRaw: reward.amountRaw, amount: reward.amountFormatted, usd: reward.amountUsd }),
    })),
    lifecycle: strategy.lifecycle.map((event) => ({ ...event, tokenDeltas: event.tokenDeltas?.map(withDeltaMoney) })),
  };
}

export function buildStrategyDetailResponse(input: {
  walletAddress: string;
  chainId: number;
  strategy: StrategyDetailView;
}): StrategyDetailResponse {
  const historyDays = input.strategy.history.map((item) => item.dayUtc).sort();
  return {
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    coveredRange: {
      startDayUtc: historyDays[0] ?? null,
      endDayUtc: historyDays.at(-1) ?? null,
    },
    strategy: {
      ...withStrategyMoney(input.strategy),
      coverageNote: buildCoverageNote(input.strategy),
    },
  };
}

export async function getStrategyDetail(input: StrategyDetailRequest) {
  await assertStrategiesAccessible(input);
  const persisted = await findStrategyDetail(input);
  if (!persisted) {
    throw new Error("STRATEGIES_REQUEST_FAILED:STRATEGY_NOT_FOUND");
  }
  const [liveSnapshot, exposures] = await Promise.all([
    getLiveSnapshot({ chainId: input.chainId, walletAddress: input.walletAddress }).catch(() => null),
    findStrategyExposures(input),
  ]);
  const strategy = withoutCurrentValueWhenClosed(applyLiveStrategyValues(exposures, liveSnapshot))
    .find((row) => row.strategyExposureId === persisted.strategyExposureId)
    ?? withoutCurrentValueWhenClosed([persisted])[0];
  return buildStrategyDetailResponse({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    strategy,
  });
}
