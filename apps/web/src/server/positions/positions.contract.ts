/**
 * Unified Positions view (spec 019): one list of manual deposits and strategy exposures. Each row has exactly one
 * kind, read from its own read model; this module only names the shared values and identities.
 */
import { normalizeOpaqueEntityId } from "@/analysis/opaqueEntityId";
import { STRATEGY_PROTOCOL_VALUES } from "@/server/strategies/strategies.contract";

export const POSITION_KIND_VALUES = ["deposit", "strategy"] as const;
export const POSITIONS_KIND_FILTER_VALUES = ["all", ...POSITION_KIND_VALUES] as const;
/** FR-004: one status set for both kinds. */
export const POSITION_STATUS_VALUES = ["open_in_range", "open_out_of_range", "open", "closed", "unknown"] as const;
export const POSITIONS_STATUS_FILTER_VALUES = ["all", "open", "open_in_range", "open_out_of_range", "closed"] as const;
export const POSITIONS_PROTOCOL_FILTER_VALUES = ["all", ...STRATEGY_PROTOCOL_VALUES] as const;
export const POSITIONS_RETURN_SIGN_FILTER_VALUES = ["all", "positive", "negative"] as const;
export const POSITIONS_COVERAGE_FILTER_VALUES = ["all", "full", "share_level", "partial", "unknown"] as const;
export const POSITIONS_SORT_VALUES = [
  "opened_desc",
  "opened_asc",
  "value_desc",
  "value_asc",
  "return_desc",
  "return_asc",
  "returnpct_desc",
  "returnpct_asc",
  "coverage_asc",
  "coverage_desc",
] as const;
export const POSITIONS_PAGE_SIZE_VALUES = [10, 25, 50, 100] as const;

export type PositionKind = (typeof POSITION_KIND_VALUES)[number];
export type PositionsKindFilter = (typeof POSITIONS_KIND_FILTER_VALUES)[number];
export type PositionStatus = (typeof POSITION_STATUS_VALUES)[number];
export type PositionsStatusFilter = (typeof POSITIONS_STATUS_FILTER_VALUES)[number];
export type PositionsProtocolFilter = (typeof POSITIONS_PROTOCOL_FILTER_VALUES)[number];
export type PositionsReturnSignFilter = (typeof POSITIONS_RETURN_SIGN_FILTER_VALUES)[number];
export type PositionsCoverageFilter = (typeof POSITIONS_COVERAGE_FILTER_VALUES)[number];
export type PositionsSort = (typeof POSITIONS_SORT_VALUES)[number];
export type PositionsPageSize = (typeof POSITIONS_PAGE_SIZE_VALUES)[number];

/** FR-019, FR-020, FR-022 defaults (user decisions D2 and D3, 2026-12-10). */
export const POSITIONS_DEFAULTS = {
  kind: "all",
  status: "open",
  protocol: "all",
  returnSign: "all",
  coverage: "all",
  sort: "value_desc",
  page: 1,
  pageSize: 25,
} as const satisfies {
  kind: PositionsKindFilter;
  status: PositionsStatusFilter;
  protocol: PositionsProtocolFilter;
  returnSign: PositionsReturnSignFilter;
  coverage: PositionsCoverageFilter;
  sort: PositionsSort;
  page: number;
  pageSize: PositionsPageSize;
};

/** Reason codes this spec adds (FR-008a, FR-010 to FR-013). */
export const POSITION_REASONS = {
  rangeShareFormulaUnverified: "range_share_formula_unverified",
  strategyIlNotComputed: "strategy_il_not_computed",
  strategyCompositionNotReconstructed: "strategy_composition_not_reconstructed",
} as const;

export function isOneOf<const TValues extends readonly (string | number)[]>(
  value: unknown,
  allowed: TValues,
): value is TValues[number] {
  return (allowed as readonly unknown[]).includes(value);
}

/** A deposit id of engine v2 starts with its chain: `chainId:positionManager:tokenId` (spec 018 FR-010). */
const CHAIN_SCOPED_ID = /^(\d+):[^:/\\\s]+(?::[^:/\\\s]+)*$/;

export type ParsedPositionKey =
  | { kind: "deposit"; chainId: number; depositId: string }
  | { kind: "strategy"; chainId: number; strategyExposureId: string };

export function depositPositionKey(depositId: string) {
  return `deposit:${depositId}`;
}

export function strategyPositionKey(chainId: number, strategyExposureId: string) {
  return `strategy:${chainId}:${strategyExposureId}`;
}

/** The chain of a chain-scoped deposit id, or null when the id carries none (a legacy UUID). */
export function depositIdChainId(depositId: string): number | null {
  const match = CHAIN_SCOPED_ID.exec(depositId);
  return match ? Number(match[1]) : null;
}

/** Parses a position key; null when it has no kind or no chain, so it is never matched by a bare id. */
export function parsePositionKey(value: string | null | undefined): ParsedPositionKey | null {
  const key = normalizeOpaqueEntityId(value);
  if (!key) return null;
  if (key.startsWith("deposit:")) {
    const depositId = key.slice("deposit:".length);
    const chainId = depositIdChainId(depositId);
    return chainId === null ? null : { kind: "deposit", chainId, depositId };
  }
  const strategy = /^strategy:(\d+):(.+)$/.exec(key);
  if (strategy && strategy[2]!.trim().length > 0) {
    return { kind: "strategy", chainId: Number(strategy[1]), strategyExposureId: strategy[2]! };
  }
  return null;
}
