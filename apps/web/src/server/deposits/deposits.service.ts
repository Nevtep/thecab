import { withDeltaMoney } from "@/server/money/money-value";
import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { knownValueChangeUsd } from "@/server/deposits/depositReturn";
import { readableAnalysisStatus } from "@/analysis/analysisStatus";
import { getLiveSnapshot } from "@/server/live/snapshot";
import { depositPending, pendingContext } from "@/server/live/pending";
import { applyLiveDepositValues } from "@/server/live/overlay";
import { applyAeroBreakEven } from "@/server/deposits/aeroBreakEven";
import { applyLivePositionBreakEven } from "@/server/deposits/assetPrices";
import { readAnalysisStatusContext } from "@/server/analysis/analysis-run.repository";
import { projectAnalysisStatus } from "@/server/analysis/status-projection";
import {
  findDepositDetail,
  findDepositSummaries,
  hasAutomatedStrategyExposure,
} from "@/server/deposits/deposits.repository";
import type {
  DepositDetailRequest,
  DepositDetailResponse,
  DepositLifecycleEventView,
  DepositSummaryView,
  DepositValueChartSeries,
  DepositsListRequest,
  DepositsListResponse,
  DepositsListSummary,
} from "@/server/deposits/deposits.types";

function compareNullableNumber(left: number | null, right: number | null) {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}

export function buildDepositsListResponse(input: {
  walletAddress: string;
  chainId: number;
  analysisStatus: "ready" | "stale";
  request: Pick<DepositsListRequest, "status" | "poolId" | "returnSign" | "startDayUtc" | "endDayUtc" | "sort" | "direction" | "page" | "pageSize">;
  rows: DepositSummaryView[];
  hasAutomatedExposure: boolean;
}): DepositsListResponse {
  const allFiltered = input.rows.filter((row) => {
    if (input.request.status !== "all" && row.status !== input.request.status) return false;
    if (input.request.poolId && row.poolId !== input.request.poolId) return false;
    const valueChange = knownValueChangeUsd(row);
    if (input.request.returnSign === "positive" && (valueChange === null || valueChange < 0)) return false;
    if (input.request.returnSign === "negative" && (valueChange === null || valueChange >= 0)) return false;
    if (!matchesDateRange(row, input.request.startDayUtc, input.request.endDayUtc)) return false;
    return true;
  });

  allFiltered.sort((left, right) => {
    let cmp = 0;
    switch (input.request.sort) {
      case "openedAt":
        cmp = (left.openedAt ?? "").localeCompare(right.openedAt ?? "");
        break;
      case "currentValue":
        cmp = left.currentValueUsd - right.currentValueUsd;
        break;
      case "totalReturn":
        cmp = compareNullableNumber(knownValueChangeUsd(left), knownValueChangeUsd(right));
        break;
      case "totalRewards":
        cmp = left.totalRewardsUsd - right.totalRewardsUsd;
        break;
      case "returnPct":
        cmp = compareNullableNumber(left.totalReturnPct, right.totalReturnPct);
        break;
    }
    if (cmp === 0) {
      cmp = left.depositId.localeCompare(right.depositId);
    }
    return input.request.direction === "asc" ? cmp : -cmp;
  });

  const totalCount = allFiltered.length;
  const startIndex = (input.request.page - 1) * input.request.pageSize;
  const items = allFiltered.slice(startIndex, startIndex + input.request.pageSize);
  const summary = {
    ...aggregateSummary(input.rows),
    hasAutomatedExposure: input.hasAutomatedExposure,
  };

  for (const item of items) {
    const componentsSum = item.totalRewardsUsd + item.realizedPnlUsd + item.unrealizedPnlUsd;
    if (Math.abs(item.totalReturnUsd - componentsSum) > 1) {
      throw new Error("DEPOSITS_REQUEST_FAILED:RECONCILIATION_DRIFT");
    }
  }

  const coveredStartDays = input.rows.map((r) => r.coveredStartDayUtc).filter((v): v is string => Boolean(v));
  const coveredEndDays = input.rows.map((r) => r.coveredEndDayUtc).filter((v): v is string => Boolean(v));

  return {
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus: input.analysisStatus,
    coveredRange: {
      startDayUtc: coveredStartDays.length > 0 ? coveredStartDays.sort()[0] : null,
      endDayUtc: coveredEndDays.length > 0 ? coveredEndDays.sort().at(-1) ?? null : null,
    },
    summary,
    items,
    page: {
      page: input.request.page,
      pageSize: input.request.pageSize,
      totalCount,
      hasMore: startIndex + items.length < totalCount,
    },
  };
}

async function assertDepositsAccessible(input: { walletAddress: string; chainId: number }) {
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
    throw new Error("DEPOSITS_REQUEST_FAILED:ANALYSIS_REQUIRED");
  }

  return { analysisStatus: readable };
}

function aggregateSummary(items: DepositSummaryView[]): DepositsListSummary {
  let currentValueUsd = 0;
  let totalRewardsUsd = 0;
  let openActiveCount = 0;
  let openOutOfRangeCount = 0;
  let closedCount = 0;
  let evidencedReturnUsd = 0;
  let evidencedReturnCount = 0;
  let capitalEnteredTotal = 0;
  let currentDeployed = 0;
  const reasonCodeSet = new Set<string>();
  let coverageStatus: DepositsListSummary["coverageStatus"] = "full";

  for (const item of items) {
    totalRewardsUsd = sumUsd([totalRewardsUsd, item.totalRewardsUsd]);
    capitalEnteredTotal = sumUsd([capitalEnteredTotal, item.capitalEnteredUsd]);
    if (item.status === "closed") closedCount += 1;
    else if (item.status === "open_out_of_range") openOutOfRangeCount += 1;
    else openActiveCount += 1;

    // "Última valuación" KPI: sum of the live value of currently open deposits
    // only — matches the Overview/Pools current-valuation KPI. Closed deposits
    // carry their close-tx exit value in `currentValueUsd`, which would inflate
    // this aggregate if included.
    if (item.status !== "closed") {
      currentValueUsd = sumUsd([currentValueUsd, item.currentValueUsd]);
      currentDeployed = sumUsd([currentDeployed, item.currentValueUsd]);
    }

    const valueChange = knownValueChangeUsd(item);
    if (valueChange !== null) {
      evidencedReturnUsd = sumUsd([evidencedReturnUsd, valueChange]);
      evidencedReturnCount += 1;
    }

    for (const code of item.coverageReasonCodes) reasonCodeSet.add(code);

    if (item.coverageStatus === "partial" || coverageStatus === "partial") {
      coverageStatus = "partial";
    } else if (item.coverageStatus === "share_level" || coverageStatus === "share_level") {
      coverageStatus = "share_level";
    } else if (item.coverageStatus === "unknown" || coverageStatus === "unknown") {
      coverageStatus = "unknown";
    }
  }

  const capitalDeployedPctOfManual = capitalEnteredTotal > 0
    ? currentDeployed / capitalEnteredTotal
    : null;
  // Results add up across successive deposits; their capital does not, so there is no percentage here.
  const totalReturnUsd = evidencedReturnCount > 0 ? evidencedReturnUsd : null;

  return {
    totalCount: items.length,
    openActiveCount,
    openOutOfRangeCount,
    closedCount,
    currentValueUsd,
    totalRewardsUsd,
    totalReturnUsd,
    returnExcludedCount: items.length - evidencedReturnCount,
    capitalDeployedPctOfManual,
    hasAutomatedExposure: false,
    coverageStatus,
    coverageReasonCodes: Array.from(reasonCodeSet),
  };
}

function matchesDateRange(item: DepositSummaryView, start: string | null, end: string | null) {
  if (!start && !end) return true;
  const openedDay = item.openedAt ? item.openedAt.slice(0, 10) : null;
  const closedDay = item.closedAt ? item.closedAt.slice(0, 10) : null;
  // Position overlaps requested range if it was active at any time in [start, end].
  if (start && closedDay && closedDay < start) return false;
  if (end && openedDay && openedDay > end) return false;
  return true;
}

function deriveValueChartSeries(input: {
  deposit: Awaited<ReturnType<typeof findDepositDetail>> extends infer T ? Exclude<T, null> : never;
}) {
  const series = {
    openedValue: [] as Array<{ occurredAt: string; usd: number; lifecycleEventId: string | null }>,
    additionalCapital: [] as Array<{ occurredAt: string; usd: number; lifecycleEventId: string | null }>,
    rewards: [] as Array<{ occurredAt: string; usd: number; lifecycleEventId: string | null }>,
    currentValue: [] as Array<{ occurredAt: string; usd: number; lifecycleEventId: string | null }>,
    withdrawal: [] as Array<{ occurredAt: string; usd: number; lifecycleEventId: string | null }>,
    closedValue: [] as Array<{ occurredAt: string; usd: number; lifecycleEventId: string | null }>,
  };

  let cumulativeRewards = 0;
  for (const event of input.deposit.lifecycle) {
    switch (event.eventType) {
      case "mint_position":
      case "transfer_in":
        series.openedValue.push({
          occurredAt: event.occurredAt,
          usd: input.deposit.openedValueUsd,
          lifecycleEventId: event.id,
        });
        break;
      case "increase_liquidity":
      case "stake":
        series.additionalCapital.push({
          occurredAt: event.occurredAt,
          usd: Math.abs(event.usdValue ?? 0),
          lifecycleEventId: event.id,
        });
        break;
      case "claim_reward":
      case "collect_fees":
        cumulativeRewards += Math.abs(event.usdValue ?? 0);
        series.rewards.push({
          occurredAt: event.occurredAt,
          usd: cumulativeRewards,
          lifecycleEventId: event.id,
        });
        break;
      case "decrease_liquidity":
      case "withdraw":
      case "unstake":
        series.withdrawal.push({
          occurredAt: event.occurredAt,
          usd: Math.abs(event.usdValue ?? 0),
          lifecycleEventId: event.id,
        });
        break;
      case "close":
      case "burn":
        series.closedValue.push({
          occurredAt: event.occurredAt,
          usd: Math.abs(event.usdValue ?? input.deposit.currentValueUsd),
          lifecycleEventId: event.id,
        });
        break;
    }
  }

  if (input.deposit.status === "closed") {
    // For closed deposits the "latest valuation" anchor sits at the close
    // event so the area chart spans the deposit lifespan (open → close)
    // instead of only emitting a single opening point.
    const closeAnchor =
      input.deposit.closedAt ??
      (input.deposit.coveredEndDayUtc
        ? `${input.deposit.coveredEndDayUtc}T00:00:00.000Z`
        : null);
    if (closeAnchor) {
      series.closedValue.push({
        occurredAt: closeAnchor,
        usd: input.deposit.currentValueUsd,
        lifecycleEventId: null,
      });
    }
  } else if (input.deposit.coveredEndDayUtc) {
    series.currentValue.push({
      occurredAt: `${input.deposit.coveredEndDayUtc}T00:00:00.000Z`,
      usd: input.deposit.currentValueUsd,
      lifecycleEventId: null,
    });
  }

  const orderedKeys: DepositValueChartSeries["key"][] = [
    "openedValue",
    "additionalCapital",
    "rewards",
    "currentValue",
    "withdrawal",
    "closedValue",
  ];

  return orderedKeys.map((key) => ({
    key,
    points: series[key],
  }));
}

function deriveValueChartGaps(lifecycle: DepositLifecycleEventView[]) {
  const gaps: DepositDetailResponse["valueChart"]["gaps"] = [];
  for (let index = 1; index < lifecycle.length; index += 1) {
    const previous = lifecycle[index - 1];
    const current = lifecycle[index];
    if (!previous || !current) continue;
    const reasonCode = [...previous.coverageReasonCodes, ...current.coverageReasonCodes].find((code) => (
      code === "coverageGap" ||
      code === "priceUnavailable" ||
      code === "missingHistoricalPrice" ||
      code === "priceFallbackDca" ||
      code === "lowConfidenceClassification"
    ));
    if (!reasonCode) continue;
    gaps.push({
      fromOccurredAt: previous.occurredAt,
      toOccurredAt: current.occurredAt,
      reasonCode,
    });
  }
  return gaps;
}

function assertDepositReconciliation(input: { totalReturnUsd: number; components: number[] }) {
  const reconstructed = sumUsd(input.components);
  if (Math.abs(input.totalReturnUsd - reconstructed) > 1e-9) {
    throw new Error("DEPOSITS_REQUEST_FAILED:RECONCILIATION_DRIFT");
  }
}

export function buildDepositDetailResponse(input: {
  walletAddress: string;
  chainId: number;
  analysisStatus: "ready" | "stale";
  deposit: NonNullable<Awaited<ReturnType<typeof findDepositDetail>>>;
}): DepositDetailResponse {
  assertDepositReconciliation({
    totalReturnUsd: input.deposit.decomposition.totalReturnUsd,
    components: [
      input.deposit.decomposition.rewardsUsd,
      input.deposit.decomposition.feesUsd,
      input.deposit.decomposition.assetPriceEffectUsd,
      input.deposit.decomposition.rebalanceEffectUsd,
      input.deposit.decomposition.realizedPnlUsd,
      input.deposit.decomposition.unrealizedPnlUsd,
      input.deposit.decomposition.unattributedUsd,
    ],
  });

  return {
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus: input.analysisStatus,
    coveredRange: {
      startDayUtc: input.deposit.coveredStartDayUtc,
      endDayUtc: input.deposit.coveredEndDayUtc,
    },
    deposit: { ...input.deposit, lifecycle: input.deposit.lifecycle.map((event) => ({ ...event, signedTokenDeltas: event.signedTokenDeltas?.map(withDeltaMoney) })) },
    valueChart: {
      series: deriveValueChartSeries({ deposit: input.deposit }),
      gaps: deriveValueChartGaps(input.deposit.lifecycle),
    },
  };
}

export async function getDepositsList(input: DepositsListRequest): Promise<DepositsListResponse> {
  const access = await assertDepositsAccessible({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
  });

  const [rows, hasAutomatedExposure] = await Promise.all([
    findDepositSummaries({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
    }),
    hasAutomatedStrategyExposure({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
    }),
  ]);

  const liveSnapshot = await getLiveSnapshot({
    chainId: input.chainId,
    walletAddress: input.walletAddress,
  }).catch(() => null);

  const { metadata } = await pendingContext(liveSnapshot, input.chainId);
  return buildDepositsListResponse({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus: access.analysisStatus,
    request: input,
    rows: await applyLivePositionBreakEven(
      applyAeroBreakEven(applyLiveDepositValues(rows, liveSnapshot), { result: liveSnapshot, chainId: input.chainId, metadata }),
      { result: liveSnapshot, chainId: input.chainId },
    ),
    hasAutomatedExposure,
  });
}

export async function getDepositDetail(input: DepositDetailRequest): Promise<DepositDetailResponse> {
  const access = await assertDepositsAccessible({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
  });

  const deposit = await findDepositDetail(input);
  if (!deposit) {
    throw new Error("DEPOSITS_REQUEST_FAILED:DEPOSIT_NOT_FOUND");
  }

  const liveSnapshot = await getLiveSnapshot({
    chainId: input.chainId,
    walletAddress: input.walletAddress,
  }).catch(() => null);

  // The chart is history, so it is built from the persisted deposit; only the returned
  // deposit's current state is overlaid.
  const response = buildDepositDetailResponse({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus: access.analysisStatus,
    deposit,
  });
  const { metadata, aeroAddress } = await pendingContext(liveSnapshot, input.chainId);
  const [current] = await applyLivePositionBreakEven(
    applyAeroBreakEven(applyLiveDepositValues([response.deposit], liveSnapshot), { result: liveSnapshot, chainId: input.chainId, metadata }),
    { result: liveSnapshot, chainId: input.chainId },
  );
  if (current.status === "closed") return { ...response, deposit: current };
  return { ...response, deposit: current, pending: depositPending(liveSnapshot, current.depositId, metadata, aeroAddress) };
}
