import type { MoneyValue } from "@/server/money/money-value";
export type PoolsAnalysisStatus = "ready" | "stale";

export type PoolsStatusFilter = "active" | "inactive" | "closed" | "all";
/** Idle balance of one token, valued as of the events that left it idle. */
export type PoolResidualToken = {
  tokenAddress: string;
  symbol: string | null;
  amountFormatted: string | null;
  valueUsd: number | null;
  money?: MoneyValue;
};

export type PoolsExposureFilter = "manual" | "automated" | "mixed" | "residual_only" | "all";
export type PoolsCoverageFilter = "full" | "share_level" | "partial" | "unknown" | "all";
export type PoolsReturnBandFilter = "positive" | "negative" | "all";
export type PoolsSortField = "currentValue" | "rewards" | "return" | "recentActivity";
export type PoolsSortDirection = "asc" | "desc";
export type PoolDetailRange = "30d" | "90d" | "180d" | "1y" | "covered";

export type PoolsListRequest = {
  walletAddress: string;
  chainId: number;
  status: PoolsStatusFilter;
  exposure: PoolsExposureFilter;
  coverage: PoolsCoverageFilter;
  returnBand: PoolsReturnBandFilter;
  search: string;
  sort: PoolsSortField;
  direction: PoolsSortDirection;
  cursor: string | null;
  limit: number;
};

export type PoolDetailRequest = {
  walletAddress: string;
  chainId: number;
  poolId: string;
  range: PoolDetailRange;
  timelineCursor: string | null;
  timelineLimit: number;
};

export type PoolsListItem = {
  poolId: string;
  label: string;
  poolAddress: string;
  tokenSymbols: string[];
  feeTierLabel: string | null;
  poolType: string | null;
  protocolFamily: string;
  status: "active" | "inactive" | "closed" | "unknown";
  exposureMix: "manual" | "automated" | "mixed" | "residual_only" | "unknown";
  currentAttributedValueUsd: number;
  /** Idle balance of the pool; never part of the current value. */
  currentResidualValueUsd?: number;
  /** When the idle balance was observed: the live block's capture time, or the last analyzed day. */
  idleValueAsOf?: string | null;
  capitalInvestedUsd: number;
  capitalEnteredUsd: number;
  capitalWithdrawnUsd: number;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  /** Value of the open positions plus what was withdrawn, minus what entered. Rewards are not in it. */
  valueChangeUsd?: number | null;
  /** Open positions against holding what was put in; null when it cannot be priced. */
  impermanentLossUsd?: number | null;
  totalRewardsUsd: number;
  investedDays: number | null;
  totalReturnPct: number | null;
  annualizedReturnPct: number | null;
  /** Capital times the days it was deployed; the weight of this return in totals. */
  capitalDaysUsd?: number | null;
  /** Time-weighted average capital of the period; never a sum of successive positions. */
  averageCapitalUsd?: number | null;
  isInRange: boolean | null;
  coverageStatus: "full" | "share_level" | "partial" | "unknown";
  coverageReasonCodes: string[];
  latestActivityAt: string | null;
  strategyLabels: string[];
  metricsEstimated: boolean;
  /** When the shown current value was observed; dated on screen when it is not a current read. */
  currentValueAsOf?: string | null;
};

export type PoolsListResponse = {
  walletAddress: string;
  chainId: number;
  analysisStatus: PoolsAnalysisStatus;
  coveredRange: {
    startDayUtc: string | null;
    endDayUtc: string | null;
  };
  summary: {
    poolCount: number;
    activePoolCount: number;
    activeInRangePoolCount: number;
    currentAttributedValueUsd: number;
    totalRewardsUsd: number;
    weightedAnnualizedReturnPct: number | null;
    impermanentLossUsd?: number | null;
    series: {
      activePoolCount: number[];
      currentAttributedValueUsd: number[];
      totalRewardsUsd: number[];
      estimatedAnnualizedReturnPct: number[];
    };
    coverageStatus: "full" | "share_level" | "partial" | "unknown";
    coverageReasonCodes: string[];
  };
  items: PoolsListItem[];
  page: {
    nextCursor: string | null;
    hasMore: boolean;
  };
};

export type PoolHistoryPoint = {
  dayUtc: string;
  totalValueUsd: number;
  deployedValueUsd: number;
  residualValueUsd: number | null;
  manualValueUsd: number;
  strategyValueUsd: number;
  rewardValueUsd: number;
  cumulativeRewardsUsd: number;
  capitalInUsd: number;
  capitalOutUsd: number;
  metadata: Record<string, unknown>;
};

export type PoolTimelineItem = {
  eventKey: string;
  eventType: string;
  occurredAt: string;
  confidence: string;
  coverageStatus: "full" | "share_level" | "partial" | "unknown";
  attributedValueUsd: number | null;
  relatedDepositId: string | null;
  relatedStrategyId: string | null;
  metadata: Record<string, unknown>;
};

export type PoolPositionToken = {
  symbol: string;
  amount: number | null;
};

export type PoolManualDepositPosition = {
  depositId: string;
  tokenId: string | null;
  status: "staked" | "open" | "closed" | "unknown";
  coverageStatus: "full" | "share_level" | "partial" | "unknown";
  tickLower: number | null;
  tickUpper: number | null;
  rangeLowerPrice: number | null;
  rangeUpperPrice: number | null;
  rangeQuoteTokenSymbol: string | null;
  rangeDisplayFractionDigits: number | null;
  isInRange: boolean | null;
  valueUsd: number | null;
  tokens: PoolPositionToken[];
  annualizedReturnPct: number | null;
};

export type PoolAutomatedStrategyPosition = {
  exposureId: string;
  strategyId: string;
  strategyLabel: string;
  coverageStatus: "full" | "share_level" | "partial" | "unknown";
  valueUsd: number | null;
  externalStrategyPositionReference?: string | null;
  externalStrategyPositionReferenceStatus?: "resolved" | "unresolved" | null;
  tokens: PoolPositionToken[];
  annualizedReturnPct: number | null;
};

export type PoolPositions = {
  manualDeposits: PoolManualDepositPosition[];
  automatedStrategies: PoolAutomatedStrategyPosition[];
};

export type PoolDetailResponse = {
  walletAddress: string;
  chainId: number;
  analysisStatus: PoolsAnalysisStatus;
  coveredRange: {
    startDayUtc: string | null;
    endDayUtc: string | null;
  };
  selectedRange: PoolDetailRange;
  header: {
    poolId: string;
    label: string;
    poolAddress: string;
    tokenSymbols: string[];
    feeTierLabel: string | null;
    poolType: string | null;
    protocolFamily: string;
    status: "active" | "inactive" | "closed" | "unknown";
    currentAttributedValueUsd: number;
    averageCapitalUsd?: number | null;
    capitalInvestedUsd: number;
    capitalEnteredUsd: number;
    capitalWithdrawnUsd: number;
    totalRewardsUsd: number;
    valueChangeUsd?: number | null;
    impermanentLossUsd?: number | null;
    investedDays: number | null;
    totalReturnPct: number | null;
    realizedPnlUsd: number | null;
    unrealizedPnlUsd: number | null;
    annualizedReturnPct: number | null;
    isInRange: boolean | null;
    coverageStatus: "full" | "share_level" | "partial" | "unknown";
    coverageReasonCodes: string[];
    strategyLabels: string[];
    metricsEstimated: boolean;
    currentValueAsOf?: string | null;
    /** AERO break-even over the pool's manual deposits (spec 018 FR-007); null without any. */
    aeroBreakEven?: import("@/server/deposits/aeroBreakEven").PoolAeroBreakEvenView | null;
  };
  segments: {
    manual: { currentValueUsd: number; coverageStatus: "full" | "share_level" | "partial" | "unknown" };
    strategy: { currentValueUsd: number; coverageStatus: "full" | "share_level" | "partial" | "unknown" };
    residual: {
      currentValueUsd: number;
      coverageStatus: "full" | "share_level" | "partial" | "unknown";
      /** When the idle balance was read live, from the last good read, or the last analyzed day. */
      asOf?: string | null;
      tokens: PoolResidualToken[];
    };
  };
  currentComposition: Array<{ tokenSymbol: string; amount: number | null; valueUsd: number | null; segment: "manual" | "strategy" | "residual" }>;
  history: {
    points: PoolHistoryPoint[];
    coverageStatus: "full" | "share_level" | "partial" | "unknown";
    coverageReasonCodes: string[];
  };
  timeline: {
    items: PoolTimelineItem[];
    nextCursor: string | null;
    hasMore: boolean;
  };
  positions: PoolPositions;
  related: {
    deposits: Array<{ id: string; label: string }>;
    strategies: Array<{ id: string; label: string }>;
    governanceRewards: Array<{ id: string; label: string }>;
  };
};
