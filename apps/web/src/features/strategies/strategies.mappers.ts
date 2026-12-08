import type {
  StrategiesListResponse,
  StrategyDetailResponse,
  StrategyLifecycleEventType,
  StrategyConfidence,
  StrategyCoverageStatus,
  StrategySummaryView,
} from "@/features/strategies/strategies.types";
import { formatDatedValue } from "@/features/deposits/deposits.mappers";
import { getExplorerBaseUrl } from "@/chains/chains";
import { formatCompactNumber, formatDecimalAmount, formatSignedPercent, formatUsd } from "@/i18n/formatters";

export type StrategyRowViewModel = StrategySummaryView & {
  formattedCurrentValue: string;
  formattedValueAsOf: string | null;
  formattedRewards: string;
  formattedTotalReturn: string;
  formattedApr: string;
  totalReturnSign: "positive" | "negative" | "neutral" | "unavailable";
  aprSign: "positive" | "negative" | "neutral" | "unavailable";
  isSelected: boolean;
};

export type StrategiesListViewModel = StrategiesListResponse & {
  formattedKpis: {
    currentStrategyValueUsd: string;
    activeStrategyCount: string;
    totalClaimedRewardsUsd: string;
    totalReturnUsd: string;
    protocolCoveragePct: string;
  };
  items: StrategyRowViewModel[];
};

export type StrategyDetailViewModel = StrategyDetailResponse & {
  formattedHeader: {
    currentValue: string;
    totalReturn: string;
    rewards: string;
  };
  coverageNoteView: StrategyDetailResponse["strategy"]["coverageNote"] & {
    tone: "success" | "warning" | "danger";
    isProminent: boolean;
    reasonLabelKeys: string[];
  };
  rewardsRows: Array<StrategyDetailResponse["strategy"]["rewards"][number] & {
    formattedAmountUsd: string;
    explorerUrl: string | null;
  }>;
  lifecycleRows: Array<StrategyDetailResponse["strategy"]["lifecycle"][number] & {
    labelKey: string;
    formattedUsdValue: string;
    explorerUrl: string | null;
  }>;
};

function formatNullableUsd(value: number | null, locale: string) {
  if (value === null) return "—";
  return formatUsd(value, locale);
}

function formatNullablePercent(value: number | null, locale: string) {
  if (value === null) return "—";
  return formatSignedPercent(value, locale);
}

function totalReturnSign(value: number | null): StrategyRowViewModel["totalReturnSign"] {
  if (value === null) return "unavailable";
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "neutral";
}

export function getStrategyCoverageTone(coverageStatus: StrategyCoverageStatus) {
  if (coverageStatus === "full") return "success" as const;
  if (coverageStatus === "unknown") return "danger" as const;
  return "warning" as const;
}

export function getStrategyCoverageLabelKey(coverageStatus: StrategyCoverageStatus) {
  return `coverage:level.${coverageStatus}`;
}

export function getStrategyConfidenceLabelKey(confidence: StrategyConfidence) {
  return `coverage:confidence.${confidence}`;
}

export function getStrategyLifecycleLabelKey(eventType: StrategyLifecycleEventType) {
  return `strategies:lifecycle.eventTypes.${eventType}`;
}

export function getStrategyTxExplorerUrl(chainId: number, txHash: string | null) {
  return txHash ? `${getExplorerBaseUrl(chainId)}/tx/${txHash}` : null;
}

/** A claim shows once: its reward rows carry the amounts, so its lifecycle entry is left out. */
export function strategyTimelineEvents(
  strategy: Pick<StrategyDetailResponse["strategy"], "lifecycle" | "rewards">,
  locale: string,
) {
  const rewardTxHashes = new Set(strategy.rewards.map((reward) => reward.txHash));
  return [
    ...strategy.lifecycle
      .filter((event) => event.eventType !== "strategy_claim" || !event.txHash || !rewardTxHashes.has(event.txHash))
      .map((event) => ({
        id: `life:${event.id}`,
        type: event.eventType as string,
        occurredAt: event.occurredAt,
        valueUsd: event.usdValue,
        detail: event.txHash ? `${event.txHash.slice(0, 10)}...${event.txHash.slice(-6)}` : null,
      })),
    ...strategy.rewards.map((reward) => ({
      id: `reward:${reward.id}`,
      type: "strategy_claim",
      occurredAt: reward.claimedAt ?? "",
      valueUsd: reward.amountUsd,
      detail: [formatDecimalAmount(reward.amountFormatted, locale, ""), reward.tokenSymbol].filter(Boolean).join(" ") || reward.txHash,
    })),
  ]
    .filter((event) => event.occurredAt)
    .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
}

/** Shares that arrived by transfer have no known cost, so a deposited total would be incomplete. */
export function strategyDepositedValueUsd(strategy: Pick<StrategySummaryView, "depositedValueUsd" | "coverageReasonCodes">) {
  return strategy.coverageReasonCodes.includes("strategy_share_cost_unknown") ? null : strategy.depositedValueUsd;
}

/** "≈" marks a figure that rests on the estimated cost of transferred shares. */
export function markEstimated(formatted: string, strategy: Pick<StrategySummaryView, "coverageReasonCodes">) {
  const estimated = strategy.coverageReasonCodes.includes("strategy_share_cost_estimated");
  return estimated && /\d/.test(formatted) ? `≈ ${formatted}` : formatted;
}

export function mapStrategiesListResponseToViewModel(
  response: StrategiesListResponse,
  locale = "en-US",
): StrategiesListViewModel {
  const selectedExposureId = response.selectedStrategy?.strategyExposureId ?? null;
  return {
    ...response,
    formattedKpis: {
      currentStrategyValueUsd: formatNullableUsd(response.kpis.currentStrategyValueUsd, locale),
      activeStrategyCount: formatCompactNumber(response.kpis.activeStrategyCount, locale),
      totalClaimedRewardsUsd: formatNullableUsd(response.kpis.totalClaimedRewardsUsd, locale),
      totalReturnUsd: markEstimated(formatNullableUsd(response.kpis.totalReturnUsd, locale), {
        coverageReasonCodes: response.strategies.flatMap((item) => item.coverageReasonCodes),
      }),
      protocolCoveragePct: formatNullablePercent(response.kpis.protocolCoveragePct, locale),
    },
    items: response.strategies.map((item) => ({
      ...item,
      formattedCurrentValue: formatNullableUsd(item.displayValueUsd ?? item.currentEstimatedValueUsd, locale),
      formattedValueAsOf: formatDatedValue(item, locale),
      formattedRewards: formatNullableUsd(item.totalRewardsUsd, locale),
      formattedTotalReturn: markEstimated(formatNullableUsd(item.totalReturnUsd, locale), item),
      formattedApr: markEstimated(formatNullablePercent(item.estimatedAnnualizedReturnPct, locale), item),
      totalReturnSign: totalReturnSign(item.totalReturnUsd),
      aprSign: totalReturnSign(item.estimatedAnnualizedReturnPct),
      isSelected: item.strategyExposureId === selectedExposureId,
    })),
  };
}

export function mapStrategyDetailResponseToViewModel(
  response: StrategyDetailResponse,
  locale = "en-US",
): StrategyDetailViewModel {
  const coverageNoteView = {
    ...response.strategy.coverageNote,
    tone: getStrategyCoverageTone(response.strategy.coverageNote.status),
    isProminent: response.strategy.coverageNote.status !== "full",
    reasonLabelKeys: response.strategy.coverageNote.reasonCodes.map((reason) => `coverage:reasons.${reason}`),
  };

  return {
    ...response,
    formattedHeader: {
      currentValue: formatNullableUsd(response.strategy.displayValueUsd ?? response.strategy.currentEstimatedValueUsd, locale),
      totalReturn: markEstimated(formatNullableUsd(response.strategy.totalReturnUsd, locale), response.strategy),
      rewards: formatNullableUsd(response.strategy.totalRewardsUsd, locale),
    },
    coverageNoteView,
    rewardsRows: response.strategy.rewards.map((reward) => ({
      ...reward,
      formattedAmountUsd: formatNullableUsd(reward.amountUsd, locale),
      explorerUrl: getStrategyTxExplorerUrl(response.chainId, reward.txHash),
    })),
    lifecycleRows: response.strategy.lifecycle.map((event) => ({
      ...event,
      labelKey: getStrategyLifecycleLabelKey(event.eventType),
      formattedUsdValue: formatNullableUsd(event.usdValue, locale),
      explorerUrl: getStrategyTxExplorerUrl(response.chainId, event.txHash),
    })),
  };
}
