import type { CapitalBreakEvenView } from "@/server/overview/capitalBreakEven";
import type { AnalysisStatus } from "@/analysis/analysisStatus";
import type {
  OverviewTrustCoverageReasonCode,
  TokenTrustReasonCode,
  TokenTrustStatus,
} from "@/server/asset-trust/assetTrust.types";
import type {
  OverviewProtocolPositionsBlock,
  ProtocolPositionCoverageReasonCode,
} from "@/server/protocol-positions/protocolPositions.types";

export const OVERVIEW_RANGES = ["30d", "90d", "full_history"] as const;

export const EXISTING_OVERVIEW_COVERAGE_REASON_CODES = [
  "analysisPending",
  "providerPartial",
  "missingPrices",
  "noRecentActivity",
] as const;

export type OverviewRange = (typeof OVERVIEW_RANGES)[number];

export type ExistingOverviewCoverageReasonCode =
  (typeof EXISTING_OVERVIEW_COVERAGE_REASON_CODES)[number];

export type OverviewCoverageReasonCode =
  | ExistingOverviewCoverageReasonCode
  | OverviewTrustCoverageReasonCode
  | ProtocolPositionCoverageReasonCode;

export type OverviewMode = "recent_view";

export type OverviewDataSource = "recent_provider_data" | "partial_fallback" | "analyzed_history";

export type OverviewCoverageStatus = "recent" | "partial" | "unknown";

export type OverviewAnalysisStatus = AnalysisStatus;

export type OverviewBlockProvenance = {
  source: OverviewDataSource;
  coverageStatus: OverviewCoverageStatus;
  coverageReasonCodes: OverviewCoverageReasonCode[] | null;
};

export type OverviewRequest = {
  walletAddress: string;
  chainId: number;
  range: OverviewRange;
};

export type OverviewAnalysisState = {
  status: OverviewAnalysisStatus;
  runId: string | null;
  stage: string;
  progressPct: number;
  lastSuccessfulRunAt: string | null;
  lastUpdatedAt: string | null;
  lastError: string | null;
};

export type OverviewCoverage = {
  status: OverviewCoverageStatus;
  confidence: "low" | "medium" | "high" | null;
  reasonCodes: OverviewCoverageReasonCode[];
  details: string | null;
};

export type OverviewSummary = OverviewBlockProvenance & {
  walletAddress: string;
  chainId: number;
  chainLabel: string;
  lastRefreshedAt: string | null;
  modeLabelKey: string;
};

export type OverviewMetrics = OverviewBlockProvenance & {
  netPortfolioValueUsd: number | null;
  deployedValueUsd: number | null;
  idleValueUsd: number | null;
  changeOverSelectedPeriodPct: number | null;
  estimatedRealizedRewardsUsd: number | null;
  realizedRewardsByKind?: { emissionsUsd: number; tradingFeesUsd: number; governanceUsd: number; unidentifiedUsd: number } | null;
  manualDepositsValueUsd: number | null;
  automatedStrategiesValueUsd: number | null;
  residualAttributedValueUsd: number | null;
  governanceValueUsd: number | null;
  exclusions: OverviewExclusionSummary | null;
};

export type OverviewChartPoint = {
  capturedAt: string;
  totalValueUsd: number | null;
  deployedValueUsd: number | null;
  idleValueUsd: number | null;
  rewardValueUsd: number | null;
};

export type OverviewChartEvent = {
  id: string;
  type: "cash_out" | "claim" | "rebalance" | "move_to_idle" | "redeploy" | "lock" | "vote" | "swap";
  occurredAt: string;
  capturedAt: string;
  detail: string | null;
  txHash: string | null;
  rewardValueUsd: number | null;
};

export type OverviewChart = OverviewBlockProvenance & {
  range: OverviewRange;
  hasRewardMarkers: boolean;
  rangeRewardsUsd?: number | null;
  points: OverviewChartPoint[];
  events: OverviewChartEvent[];
};

export type OverviewDistributionCompositionToken = {
  symbol: string;
  tokenAddress: string | null;
  amount: number | null;
  valueUsd?: number | null;
};

export type OverviewDistributionCompositionEntry = {
  positionKey: string;
  label: string;
  valueUsd: number | null;
  tokens: OverviewDistributionCompositionToken[];
};

export type OverviewDistribution = OverviewBlockProvenance & {
  slices: Array<{
    dimension: "manual_deposit" | "staked_lp" | "strategy" | "idle" | "governance" | "deployed";
    label: string;
    valueUsd: number;
    coverageStatus: OverviewCoverageStatus | null;
    composition: OverviewDistributionCompositionEntry[] | null;
  }>;
  exclusions: OverviewExclusionSummary | null;
};

export type OverviewExclusionSummary = {
  excludedAssetCount: number;
  excludedValueUsd: number | null;
  reasonCodes: OverviewTrustCoverageReasonCode[];
  includesUnpricedVisibleAssets: boolean;
};

export type HiddenAssetSummary = {
  hiddenCount: number;
  hiddenValueUsd: number | null;
  reasonCodes: OverviewTrustCoverageReasonCode[];
  affectsTotals: boolean;
  allVisibleAssetsUnpricedOrZero: boolean;
};

export type OverviewAssets = OverviewBlockProvenance & {
  rows: Array<{
    tokenAddress: string | null;
    chainId: number;
    symbol: string;
    name: string | null;
    balance: string;
    priceUsd: number | null;
    valueUsd: number | null;
    movement24hPct: number | null;
    movement7dPct: number | null;
    classification: "deployed" | "idle" | "residual" | "reward" | "governance" | "unknown";
    priceConfidence: "low" | "medium" | "high" | null;
    trustStatus: TokenTrustStatus;
    trustReasonCodes: TokenTrustReasonCode[];
    isHiddenByDefault: boolean;
    classifierVersion: string | null;
  }>;
  hiddenSummary: HiddenAssetSummary | null;
  defaultVisibleCount: number;
};

export type OverviewActivity = OverviewBlockProvenance & {
  items: Array<{
    id: string;
    occurredAt: string;
    eventType: string;
    classification: string | null;
    labelKey: string;
    detail: string | null;
    txHash: string | null;
    confidence: "low" | "medium" | "high" | null;
    isUnclassified: boolean;
  }>;
};

export type OverviewResponse = {
  walletAddress: string;
  chainId: number;
  mode: OverviewMode;
  selectedRange: OverviewRange;
  analysis: OverviewAnalysisState;
  coverage: OverviewCoverage;
  summary: OverviewSummary;
  metrics: OverviewMetrics;
  chart: OverviewChart;
  distribution: OverviewDistribution;
  assets: OverviewAssets;
  protocolPositions: OverviewProtocolPositionsBlock;
  activity: OverviewActivity;
  /** Spec 018 FR-016; present on the full current-state response only. */
  capitalBreakEven?: CapitalBreakEvenView | null;
};
