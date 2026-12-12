import { toMoneyValue } from "@/server/money/money-value";
import { displayedPoolValueUsd, summarizePools } from "@/server/pools/poolsSummary";
import { applyLiveIdleBalances } from "@/server/live/idle";
import { applyLivePoolValues } from "@/server/live/overlay";
import { getLiveSnapshot } from "@/server/live/snapshot";
import { pendingContext } from "@/server/live/pending";
import { applyLiveDepositValues } from "@/server/live/overlay";
import { poolAeroBreakEven } from "@/server/deposits/aeroBreakEven";
import { findDepositSummaries } from "@/server/deposits/deposits.repository";
import { readableAnalysisStatus } from "@/analysis/analysisStatus";
import { readAnalysisStatusContext } from "@/server/analysis/analysis-run.repository";
import { projectAnalysisStatus } from "@/server/analysis/status-projection";
import { listPoolSummaries, readPoolHistory, readPoolPositions, readPoolSummarySeries, readPoolTimeline } from "@/server/pools/pools.repository";
import type { PoolDetailRequest, PoolDetailResponse, PoolPositions, PoolResidualToken, PoolsListRequest, PoolsListResponse } from "@/server/pools/pools.types";

function compareNullableNumber(left: number | null, right: number | null) {
  if (left === right) {
    return 0;
  }

  if (left === null) {
    return 1;
  }

  if (right === null) {
    return -1;
  }

  return left - right;
}

async function assertPoolsAccessible(input: {
  walletAddress: string;
  chainId: number;
}) {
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
    throw new Error("POOLS_REQUEST_FAILED:ANALYSIS_REQUIRED");
  }

  return {
    analysisStatus: readable,
  };
}

/** The listed positions take the values already overlaid on the pool row. */
function withCurrentValues(positions: PoolPositions, summary: { positions?: { manualDeposits?: unknown[]; automatedStrategies?: unknown[] } }): PoolPositions {
  const deposits = new Map(((summary.positions?.manualDeposits ?? []) as PoolPositions["manualDeposits"]).map((item) => [item.depositId, item]));
  const strategies = new Map(((summary.positions?.automatedStrategies ?? []) as PoolPositions["automatedStrategies"]).map((item) => [item.exposureId, item]));
  return {
    manualDeposits: positions.manualDeposits.map((item) => deposits.get(item.depositId) ?? item),
    automatedStrategies: positions.automatedStrategies.map((item) => strategies.get(item.exposureId) ?? item),
  };
}

/** Persisted pool rows with their current value, range and status read live. */
async function listCurrentPoolSummaries(input: { walletAddress: string; chainId: number }) {
  const [rows, liveSnapshot] = await Promise.all([
    listPoolSummaries(input),
    getLiveSnapshot(input).catch(() => null),
  ]);
  // Idle lots only serve the live spending order; they are not part of the response.
  return applyLiveIdleBalances(applyLivePoolValues(rows, liveSnapshot), liveSnapshot).map((row) => {
    const shown = { ...row };
    delete shown.idleLots;
    return shown;
  });
}

export async function getPoolsList(input: PoolsListRequest): Promise<PoolsListResponse> {
  const access = await assertPoolsAccessible({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
  });
  const summaryRows = await listCurrentPoolSummaries({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
  });
  const searchTerm = input.search.trim().toLowerCase();
  const filtered = summaryRows.filter((row) => {
    if (input.status !== "all" && row.status !== input.status) {
      return false;
    }

    if (input.exposure !== "all" && row.exposureMix !== input.exposure) {
      return false;
    }

    if (input.coverage !== "all" && row.coverageStatus !== input.coverage) {
      return false;
    }

    if (input.returnBand === "positive" && (row.annualizedReturnPct ?? 0) < 0) {
      return false;
    }

    if (input.returnBand === "negative" && (row.annualizedReturnPct ?? 0) >= 0) {
      return false;
    }

    if (searchTerm.length > 0) {
      const haystack = [row.label, ...row.tokenSymbols, row.poolAddress].join(" ").toLowerCase();
      if (!haystack.includes(searchTerm)) {
        return false;
      }
    }

    return true;
  });

  filtered.sort((left, right) => {
    let result = 0;
    switch (input.sort) {
      case "currentValue":
        result = displayedPoolValueUsd(left) - displayedPoolValueUsd(right);
        break;
      case "rewards":
        result = left.totalRewardsUsd - right.totalRewardsUsd;
        break;
      case "return":
        result = compareNullableNumber(left.annualizedReturnPct, right.annualizedReturnPct);
        break;
      case "recentActivity":
        result = (left.latestActivityAt ?? "").localeCompare(right.latestActivityAt ?? "");
        break;
    }

    return input.direction === "asc" ? result : -result;
  });

  const offset = input.cursor ? Number.parseInt(input.cursor, 10) : 0;
  const items = filtered.slice(offset, offset + input.limit);
  const nextOffset = offset + input.limit;
  const summarySeries = await readPoolSummarySeries({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    poolIds: summaryRows.map((row) => row.poolId),
  });
  const coveredStartDays = filtered
    .map((row) => row.coveredStartDayUtc)
    .filter((value): value is string => typeof value === "string" && value.length > 0);
  const coveredEndDays = filtered
    .map((row) => row.coveredEndDayUtc)
    .filter((value): value is string => typeof value === "string" && value.length > 0);

  return {
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus: access.analysisStatus,
    coveredRange: {
      startDayUtc: coveredStartDays.length > 0
        ? coveredStartDays.reduce((min, value) => value < min ? value : min)
        : null,
      endDayUtc: coveredEndDays.length > 0
        ? coveredEndDays.reduce((max, value) => value > max ? value : max)
        : null,
    },
    // KPIs describe the whole screen: filters only change the rows.
    summary: { ...summarizePools(summaryRows), series: summarySeries },
    items,
    page: {
      nextCursor: nextOffset < filtered.length ? String(nextOffset) : null,
      hasMore: nextOffset < filtered.length,
    },
  };
}

/** The idle part of a pool, dated by its own read: live balance, last good one, or last analyzed day. */
export function residualSegment(summary: {
  currentResidualValueUsd: number;
  coverageStatus: PoolDetailResponse["segments"]["residual"]["coverageStatus"];
  residualTokens?: Array<Omit<PoolResidualToken, "money">>;
  idleValueAsOf?: string | null;
}): PoolDetailResponse["segments"]["residual"] {
  return {
    currentValueUsd: summary.currentResidualValueUsd,
    coverageStatus: summary.coverageStatus,
    asOf: summary.idleValueAsOf ?? null,
    tokens: (summary.residualTokens ?? []).map((token) => ({ ...token, money: toMoneyValue({ amount: token.amountFormatted, usd: token.valueUsd }) })),
  };
}

/**
 * AERO break-even of a pool over its manual deposits (spec 018 FR-007): the deposits read model
 * plus the same live read every screen uses. Nothing is written back.
 */
async function readPoolAeroBreakEven(input: { walletAddress: string; chainId: number; poolId: string }) {
  const [rows, liveSnapshot] = await Promise.all([
    findDepositSummaries({ walletAddress: input.walletAddress, chainId: input.chainId }),
    getLiveSnapshot({ chainId: input.chainId, walletAddress: input.walletAddress }).catch(() => null),
  ]);
  const { metadata } = await pendingContext(liveSnapshot, input.chainId);
  return poolAeroBreakEven(applyLiveDepositValues(rows, liveSnapshot), input.poolId, { result: liveSnapshot, chainId: input.chainId, metadata });
}

export async function getPoolDetail(input: PoolDetailRequest): Promise<PoolDetailResponse> {
  const access = await assertPoolsAccessible({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
  });
  const summaryRows = await listCurrentPoolSummaries({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
  });
  const summary = summaryRows.find((row) => row.poolId === input.poolId) ?? null;

  if (!summary) {
    throw new Error("POOLS_REQUEST_FAILED:POOL_NOT_FOUND");
  }

  const [historyRows, timelineRows, positions, aeroBreakEven] = await Promise.all([
    readPoolHistory({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      poolId: input.poolId,
      range: input.range,
    }),
    readPoolTimeline({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      poolId: input.poolId,
    }),
    readPoolPositions({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      poolId: input.poolId,
      fallbackTokenSymbols: summary.tokenSymbols,
    }),
    readPoolAeroBreakEven({ walletAddress: input.walletAddress, chainId: input.chainId, poolId: input.poolId }),
  ]);
  const timelineOffset = input.timelineCursor ? Number.parseInt(input.timelineCursor, 10) : 0;
  const timelineItems = timelineRows.slice(timelineOffset, timelineOffset + input.timelineLimit);
  const nextOffset = timelineOffset + input.timelineLimit;
  const governanceRewardLinks = timelineItems
    .filter((row) => row.metadataJson?.governanceReward === true && typeof row.metadataJson.rewardEventId === "string")
    .map((row) => ({
      id: row.metadataJson.rewardEventId as string,
      label: row.eventType,
    }));

  return {
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus: access.analysisStatus,
    coveredRange: {
      startDayUtc: summary.coveredStartDayUtc,
      endDayUtc: summary.coveredEndDayUtc,
    },
    selectedRange: input.range,
    header: {
      poolId: summary.poolId,
      label: summary.label,
      poolAddress: summary.poolAddress,
      tokenSymbols: summary.tokenSymbols,
      feeTierLabel: summary.feeTierLabel,
      poolType: summary.poolType,
      protocolFamily: summary.protocolFamily,
      status: summary.status,
      currentAttributedValueUsd: summary.currentAttributedValueUsd,
      capitalInvestedUsd: summary.capitalInvestedUsd,
      averageCapitalUsd: summary.averageCapitalUsd ?? null,
      capitalEnteredUsd: summary.capitalEnteredUsd,
      capitalWithdrawnUsd: summary.capitalWithdrawnUsd,
      totalRewardsUsd: summary.totalRewardsUsd,
      valueChangeUsd: summary.valueChangeUsd ?? null,
      impermanentLossUsd: summary.impermanentLossUsd ?? null,
      investedDays: summary.investedDays,
      totalReturnPct: summary.totalReturnPct,
      realizedPnlUsd: summary.realizedPnlUsd,
      unrealizedPnlUsd: summary.unrealizedPnlUsd,
      annualizedReturnPct: summary.annualizedReturnPct,
      isInRange: summary.isInRange,
      coverageStatus: summary.coverageStatus,
      coverageReasonCodes: summary.coverageReasonCodes,
      strategyLabels: summary.strategyLabels,
      metricsEstimated: summary.metricsEstimated,
      currentValueAsOf: summary.currentValueAsOf,
      aeroBreakEven,
    },
    segments: {
      manual: { currentValueUsd: summary.currentManualValueUsd, coverageStatus: summary.coverageStatus },
      strategy: { currentValueUsd: summary.currentStrategyValueUsd, coverageStatus: summary.coverageStatus },
      residual: residualSegment(summary),
    },
    currentComposition: [
      {
        tokenSymbol: summary.tokenSymbols[0] ?? summary.label,
        amount: null,
        valueUsd: summary.currentAttributedValueUsd,
        segment: "manual",
      },
    ],
    history: {
      points: historyRows.map((row) => ({
        dayUtc: row.dayUtc,
        totalValueUsd: row.totalValueUsd,
        deployedValueUsd: row.deployedValueUsd,
        // An unpriced movement leaves the idle balance unknown from then on, never at a partial figure.
        residualValueUsd: row.metadata.residualValueMissing ? null : row.residualValueUsd,
        manualValueUsd: row.manualValueUsd,
        strategyValueUsd: row.strategyValueUsd,
        rewardValueUsd: row.rewardValueUsd,
        cumulativeRewardsUsd: row.cumulativeRewardsUsd,
        capitalInUsd: row.capitalInUsd,
        capitalOutUsd: row.capitalOutUsd,
        metadata: row.metadata,
      })),
      coverageStatus: summary.coverageStatus,
      coverageReasonCodes: summary.coverageReasonCodes,
    },
    timeline: {
      items: timelineItems.map((row) => ({
        eventKey: row.eventKey,
        eventType: row.eventType,
        occurredAt: row.occurredAt.toISOString(),
        confidence: row.confidence,
        coverageStatus: row.coverageStatus,
        attributedValueUsd: row.attributedValueUsd === null ? null : Number(row.attributedValueUsd),
        relatedDepositId: row.relatedDepositId,
        relatedStrategyId: row.relatedStrategyId,
        metadata: row.metadataJson ?? {},
      })),
      nextCursor: nextOffset < timelineRows.length ? String(nextOffset) : null,
      hasMore: nextOffset < timelineRows.length,
    },
    positions: withCurrentValues(positions, summary),
    related: {
      deposits: timelineItems
        .filter((row) => row.relatedDepositId)
        .map((row) => ({ id: row.relatedDepositId!, label: row.eventType })),
      strategies: timelineItems
        .filter((row) => row.relatedStrategyId)
        .map((row) => ({ id: row.relatedStrategyId!, label: row.eventType })),
      governanceRewards: governanceRewardLinks,
    },
  };
}
