import type { AeroBreakEvenView } from "@/server/deposits/aeroBreakEven";
import type { DepositPoolKind } from "@/server/deposits/deposits.contract";
import type {
  PositionKind,
  PositionStatus,
  PositionsCoverageFilter,
  PositionsKindFilter,
  PositionsPageSize,
  PositionsProtocolFilter,
  PositionsReturnSignFilter,
  PositionsSort,
  PositionsStatusFilter,
} from "@/server/positions/positions.contract";
import type { StrategyPoolMappingStatus, StrategyProtocol } from "@/server/strategies/strategies.contract";

export type PositionCoverageStatus = "full" | "share_level" | "partial" | "unknown";
export type PositionConfidence = "high" | "medium" | "low" | "degraded" | "unknown";

/**
 * A figure that is known, unknown (`unavailable`, with its reasons) or meaningless for the row's kind
 * (`not_applicable`). The two absences are rendered differently.
 */
export type PositionFigure =
  | { status: "available"; value: number }
  | { status: "unavailable"; value: null; reasonCodes: string[] }
  | { status: "not_applicable"; value: null };

/** FR-008a: share of the active liquidity of the pool's current range. */
export type PositionRangeShare =
  | { status: "available"; pct: number; outOfRange: boolean }
  | { status: "unavailable"; pct: null; reasonCodes: string[] }
  | { status: "not_applicable"; pct: null };

export type PositionSummaryView = {
  positionKey: string;
  kind: PositionKind;
  chainId: number;
  label: string;
  poolId: string | null;
  poolLabel: string | null;
  poolMappingStatus: StrategyPoolMappingStatus;
  /** Strategy provider (FR-007); null for deposits. */
  protocol: StrategyProtocol | null;
  /** Identity references: the NFT token id of a deposit, strategy and wrapper references of a strategy. */
  references: {
    depositId: string | null;
    tokenId: string | null;
    poolKind: DepositPoolKind | null;
    strategyId: string | null;
    strategyExposureId: string | null;
    wrapperAddress: string | null;
    shareSymbol: string | null;
  };
  status: PositionStatus;
  openedAt: string | null;
  closedAt: string | null;
  netCapitalUsd: number | null;
  /** Open positions only; a closed position shows `closedValueUsd`. */
  currentValueUsd: number | null;
  closedValueUsd: number | null;
  currentValueAsOf: string | null;
  totalRewardsUsd: number | null;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  totalReturnUsd: number | null;
  totalReturnPct: number | null;
  estimatedAnnualizedReturnPct: number | null;
  rangeShare: PositionRangeShare;
  /** FR-008b: whether the spec 020 badge applies; the badge itself comes from the decision badges route. */
  statusBadge: "applicable" | "not_applicable";
  /** Spec 018 blocks (FR-010 to FR-013). */
  aeroBreakEven: AeroBreakEvenView;
  impermanentLossUsd: PositionFigure;
  differenceVsHoldingUsd: PositionFigure;
  assetBreakEvenPriceUsd: PositionFigure;
  capitalBreakEvenPriceUsd: PositionFigure;
  coverageStatus: PositionCoverageStatus;
  confidence: PositionConfidence;
  coverageReasonCodes: string[];
};

export type PositionsListRequest = {
  walletAddress: string;
  chainId: number;
  kind: PositionsKindFilter;
  status: PositionsStatusFilter;
  protocol: PositionsProtocolFilter;
  poolId: string | null;
  from: string | null;
  to: string | null;
  returnSign: PositionsReturnSignFilter;
  coverage: PositionsCoverageFilter;
  search: string;
  sort: PositionsSort;
  page: number;
  pageSize: PositionsPageSize;
};

/** One KPI of the strip (FR-009): never a confident total when a position is left out or not `full`. */
export type PositionsKpi = {
  value: number | null;
  coverage: "full" | "partial";
  includedCount: number;
  excludedCount: number;
  /** Impermanent-loss totals only: strategies left out until the user decides how they join (spec 021 FR-008). */
  excludedStrategyCount?: number;
};

export type PositionsKpis = {
  count: { total: number; open: number; closed: number; unknown: number; deposits: number; strategies: number };
  netCapitalUsd: PositionsKpi;
  currentValueUsd: PositionsKpi;
  totalRewardsUsd: PositionsKpi;
  impermanentLossUsd: PositionsKpi;
  differenceVsHoldingUsd: PositionsKpi;
  realizedPnlUsd: PositionsKpi;
  totalReturnUsd: PositionsKpi;
};

export type PositionsListResponse = {
  walletAddress: string;
  chainId: number;
  analysisStatus: "ready" | "stale";
  /** Every position of the wallet on this chain, whatever the filters match. */
  totalPositionCount: number;
  /** Counts per kind before filtering, for the empty states (FR-028). */
  kindCounts: { deposits: number; strategies: number };
  kpis: PositionsKpis;
  availablePools: Array<{ poolId: string; label: string }>;
  availableProtocols: StrategyProtocol[];
  items: PositionSummaryView[];
  page: { page: number; pageSize: PositionsPageSize; totalCount: number; totalPages: number };
};

export type PositionDetailRequest = {
  walletAddress: string;
  chainId: number;
  positionKey: string;
};

export type PositionDetailResponse = {
  walletAddress: string;
  chainId: number;
  analysisStatus: "ready" | "stale";
  position: PositionSummaryView;
};
