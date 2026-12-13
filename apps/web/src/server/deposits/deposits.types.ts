import type { MoneyValue } from "@/server/money/money-value";
import type { AeroBreakEvenInputs, AeroBreakEvenView } from "@/server/deposits/aeroBreakEven";
import type { AssetBreakEvenView, CapitalBreakEvenView, PositionBreakEvenInputs } from "@/server/deposits/positionBreakEven";
import type {
  DepositConfidence,
  DepositCoverageStatus,
  DepositLifecycleEventType,
  DepositPoolKind,
  DepositPriceSource,
  DepositSummaryStatus,
  DepositValueChartGapReasonCode,
  DepositValueChartSeriesKey,
  DepositsAnalysisStatus,
  DepositsReturnSignFilter,
  DepositsSortDirection,
  DepositsSortField,
  DepositsStatusFilter,
} from "@/server/deposits/deposits.contract";

export type {
  DepositConfidence,
  DepositCoverageStatus,
  DepositLifecycleEventType,
  DepositPoolKind,
  DepositPriceSource,
  DepositSummaryStatus,
  DepositValueChartGapReasonCode,
  DepositValueChartSeriesKey,
  DepositsAnalysisStatus,
  DepositsReturnSignFilter,
  DepositsSortDirection,
  DepositsSortField,
  DepositsStatusFilter,
};

export type DepositsListRequest = {
  walletAddress: string;
  chainId: number;
  status: DepositsStatusFilter;
  poolId: string | null;
  startDayUtc: string | null;
  endDayUtc: string | null;
  returnSign: DepositsReturnSignFilter;
  sort: DepositsSortField;
  direction: DepositsSortDirection;
  page: number;
  pageSize: number;
};

export type DepositDetailRequest = {
  walletAddress: string;
  chainId: number;
  depositId: string;
};

export type DepositSummaryView = {
  depositId: string;
  poolId: string;
  poolLabel: string;
  positionLabel: string;
  poolKind: DepositPoolKind;
  feeTierBps: number | null;
  tokenId: string | null;
  token0Symbol: string | null;
  token1Symbol: string | null;
  status: DepositSummaryStatus;
  openedAt: string | null;
  closedAt: string | null;
  openedByTransferIn: boolean;
  openedValueUsd: number;
  currentValueUsd: number;
  /** When `currentValueUsd` was observed: live capture time, or the last analyzed day. */
  currentValueAsOf?: string | null;
  capitalEnteredUsd: number;
  capitalWithdrawnUsd: number;
  totalRewardsUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  totalReturnUsd: number;
  totalReturnPct: number | null;
  /** Time-weighted capital behind the annualized return; null when it cannot be evidenced. */
  averageCapitalUsd?: number | null;
  investedDays?: number | null;
  estimatedAnnualizedReturnPct: number | null;
  isInRange: boolean | null;
  rangeLowerPrice: number | null;
  rangeUpperPrice: number | null;
  coverageStatus: DepositCoverageStatus;
  confidence: DepositConfidence;
  coverageReasonCodes: string[];
  coveredStartDayUtc: string | null;
  coveredEndDayUtc: string | null;
  mellowStrategyCrossLinkId?: string | null;
  mellowStrategyExternalPositionReference?: string | null;
  mellowStrategyExternalPositionReferenceStatus?: "resolved" | "unresolved" | null;
  /** Persisted inputs of the AERO break-even (spec 018); absent on rows analyzed before it. */
  aeroBreakEvenInputs?: AeroBreakEvenInputs | null;
  /** AERO break-even at request time (spec 018 FR-001). */
  aeroBreakEven?: AeroBreakEvenView;
  /** Persisted inputs of the asset and capital break-even prices (spec 018 FR-014, FR-015). */
  positionBreakEvenInputs?: PositionBreakEvenInputs | null;
  /** Asset break-even of a closed deposit at request time (spec 018 FR-014). */
  assetBreakEven?: AssetBreakEvenView;
  /** Capital break-even of the deposit at request time (spec 018 FR-015). */
  capitalBreakEven?: CapitalBreakEvenView;
};

export type DepositsListSummary = {
  totalCount: number;
  openActiveCount: number;
  openOutOfRangeCount: number;
  closedCount: number;
  currentValueUsd: number;
  totalRewardsUsd: number;
  totalReturnUsd: number | null;
  /** Deposits without an evidenced result, left out of the total above. */
  returnExcludedCount?: number;
  capitalDeployedPctOfManual: number | null;
  hasAutomatedExposure: boolean;
  coverageStatus: DepositCoverageStatus;
  coverageReasonCodes: string[];
};

export type DepositLifecycleTokenDelta = {
  tokenAddress: string | null;
  symbol: string | null;
  direction: "in" | "out";
  amountRaw: string;
  amountFormatted: string | null;
  usdValue: number | null;
  money?: MoneyValue;
  priceSource: DepositPriceSource | null;
};

export type DepositLifecycleEventView = {
  id: string;
  sequenceIndex: number;
  eventType: DepositLifecycleEventType;
  occurredAt: string;
  txHash: string;
  logIndex: number;
  blockNumber: number;
  usdValue: number | null;
  signedTokenDeltas: DepositLifecycleTokenDelta[];
  /** What the position already held when it arrived by migration or share transfer. */
  heldTokenDeltas?: Array<{ tokenAddress: string | null; amountFormatted: string | null }>;
  priceSource: DepositPriceSource | null;
  confidence: DepositConfidence;
  inferredActionId: string | null;
  coverageReasonCodes: string[];
  metadata: Record<string, unknown>;
};

export type DepositPerformanceDecompositionView = {
  totalReturnUsd: number;
  rewardsUsd: number;
  feesUsd: number;
  assetPriceEffectUsd: number;
  rebalanceEffectUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  unattributedUsd: number;
  unattributedReasonCodes: string[];
  componentPercentages: Record<string, number>;
};

export type DepositValueChartPoint = {
  occurredAt: string;
  usd: number;
  lifecycleEventId: string | null;
};

export type DepositValueChartSeries = {
  key: DepositValueChartSeriesKey;
  points: DepositValueChartPoint[];
};

export type DepositValueChartGap = {
  fromOccurredAt: string;
  toOccurredAt: string;
  reasonCode: DepositValueChartGapReasonCode;
};

export type DepositValueChartView = {
  series: DepositValueChartSeries[];
  gaps: DepositValueChartGap[];
};

export type DepositDetailView = DepositSummaryView & {
  tickLower: number | null;
  tickUpper: number | null;
  token0Address: string | null;
  token1Address: string | null;
  capitalEnteredUsd: number;
  capitalWithdrawnUsd: number;
  decomposition: DepositPerformanceDecompositionView;
  lifecycle: DepositLifecycleEventView[];
  mellowStrategyCrossLinkId: string | null;
  mellowStrategyExternalPositionReference?: string | null;
  mellowStrategyExternalPositionReferenceStatus?: "resolved" | "unresolved" | null;
};

export type DepositsCoveredRange = {
  startDayUtc: string | null;
  endDayUtc: string | null;
};

export type DepositsListResponse = {
  walletAddress: string;
  chainId: number;
  analysisStatus: DepositsAnalysisStatus;
  coveredRange: DepositsCoveredRange;
  summary: DepositsListSummary;
  items: DepositSummaryView[];
  page: {
    page: number;
    pageSize: number;
    totalCount: number;
    hasMore: boolean;
  };
};

export type DepositDetailResponse = {
  walletAddress: string;
  chainId: number;
  analysisStatus: DepositsAnalysisStatus;
  coveredRange: DepositsCoveredRange;
  deposit: DepositDetailView;
  /** Live claimable amounts; null when the chain could not be read, absent for closed deposits. */
  pending?: import("@/server/live/pending").PendingRewards | null;
  valueChart: DepositValueChartView;
};
