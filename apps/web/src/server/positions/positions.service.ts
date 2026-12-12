/**
 * Unified Positions list and detail (spec 019). Rows come only from the engine v2 deposits and strategies read
 * models; the only live reads are the ones the deposits screen already makes for open deposits (spec 017 FR-006,
 * spec 018 FR-006), through the shared cached reader. Strategy rows add no live read (FR-031); the spec 018 blocks
 * of a strategy (spec 021) take the current AERO price from a snapshot that read already cached.
 */
import { readableAnalysisStatus } from "@/analysis/analysisStatus";
import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { readAnalysisStatusContext } from "@/server/analysis/analysis-run.repository";
import { projectAnalysisStatus } from "@/server/analysis/status-projection";
import { applyAeroBreakEven, liveAeroPrice } from "@/server/deposits/aeroBreakEven";
import { applyLivePositionBreakEven } from "@/server/deposits/assetPrices";
import { findDepositSummaries } from "@/server/deposits/deposits.repository";
import { applyLiveDepositValues } from "@/server/live/overlay";
import { pendingContext } from "@/server/live/pending";
import { getLiveSnapshot, peekLiveSnapshot } from "@/server/live/snapshot";
import { parsePositionKey, type PositionStatus } from "@/server/positions/positions.contract";
import { depositToPosition, strategyToPosition } from "@/server/positions/positions.mappers";
import type {
  PositionDetailRequest,
  PositionDetailResponse,
  PositionFigure,
  PositionsKpi,
  PositionsKpis,
  PositionsListRequest,
  PositionsListResponse,
  PositionSummaryView,
} from "@/server/positions/positions.types";
import { findStrategyExposures } from "@/server/strategies/strategies.repository";
import { withoutCurrentValueWhenClosed } from "@/server/strategies/strategies.service";

export type PositionsListQuery = Omit<PositionsListRequest, "walletAddress" | "chainId">;

const OPEN_STATUSES = new Set<PositionStatus>(["open_in_range", "open_out_of_range", "open"]);
const COVERAGE_RANK = { full: 0, share_level: 1, partial: 2, unknown: 3 } as const;

function matchesStatus(row: PositionSummaryView, status: PositionsListQuery["status"]) {
  if (status === "all") return true;
  if (status === "open") return OPEN_STATUSES.has(row.status);
  // `unknown` matches only "all" (FR-004); range filters match deposits only (FR-019).
  return row.status === status;
}

function matchesSearch(row: PositionSummaryView, search: string) {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  const refs = row.references;
  return [row.label, row.poolLabel, refs.tokenId, refs.strategyId, refs.strategyExposureId, refs.wrapperAddress, refs.shareSymbol]
    .some((value) => value?.toLowerCase().includes(needle));
}

function matches(row: PositionSummaryView, request: PositionsListQuery) {
  if (request.kind !== "all" && row.kind !== request.kind) return false;
  if (!matchesStatus(row, request.status)) return false;
  // The protocol filter matches strategies only (FR-019).
  if (request.protocol !== "all" && (row.kind !== "strategy" || row.protocol !== request.protocol)) return false;
  if (request.poolId && row.poolId !== request.poolId) return false;
  if (request.coverage !== "all" && row.coverageStatus !== request.coverage) return false;
  const openedDay = row.openedAt?.slice(0, 10) ?? null;
  if ((request.from || request.to) && openedDay === null) return false;
  if (request.from && openedDay! < request.from) return false;
  if (request.to && openedDay! > request.to) return false;
  if (request.returnSign === "positive" && (row.totalReturnUsd === null || row.totalReturnUsd < 0)) return false;
  if (request.returnSign === "negative" && (row.totalReturnUsd === null || row.totalReturnUsd >= 0)) return false;
  return matchesSearch(row, request.search);
}

/** Current value of an open position, closed value of a closed one (FR-020). */
export function positionValueUsd(row: PositionSummaryView) {
  return row.status === "closed" ? row.closedValueUsd : row.currentValueUsd;
}

function sortValue(row: PositionSummaryView, sort: PositionsListQuery["sort"]): number | string | null {
  if (sort.startsWith("opened")) return row.openedAt;
  if (sort.startsWith("value")) return positionValueUsd(row);
  if (sort.startsWith("returnpct")) return row.totalReturnPct;
  if (sort.startsWith("return")) return row.totalReturnUsd;
  return COVERAGE_RANK[row.coverageStatus];
}

function comparePositions(sort: PositionsListQuery["sort"]) {
  const descending = sort.endsWith("_desc");
  return (left: PositionSummaryView, right: PositionSummaryView) => {
    const a = sortValue(left, sort);
    const b = sortValue(right, sort);
    // Unknown values go last in either direction; ties break by position key so the order is deterministic.
    if (a === null && b !== null) return 1;
    if (b === null && a !== null) return -1;
    if (a !== null && b !== null && a !== b) {
      const cmp = typeof a === "string" ? a.localeCompare(String(b)) : a - (b as number);
      return descending ? -cmp : cmp;
    }
    return left.positionKey.localeCompare(right.positionKey);
  };
}

function kpi(rows: PositionSummaryView[], read: (row: PositionSummaryView) => number | null): PositionsKpi {
  const included = rows.filter((row) => read(row) !== null);
  const excludedCount = rows.length - included.length;
  const partial = excludedCount > 0 || included.some((row) => row.coverageStatus !== "full");
  return {
    value: included.length === 0 ? null : sumUsd(included.map((row) => read(row) as number)),
    coverage: partial ? "partial" : "full",
    includedCount: included.length,
    excludedCount,
  };
}

const figureValue = (value: PositionFigure) => value.value;

/**
 * Spec 021 FR-008: strategy IL is shown per position only until the user decides how it joins totals (open
 * decisions D2, D3). The total covers deposits, is partial, and says how many strategies it leaves out.
 */
function depositOnlyKpi(rows: PositionSummaryView[], read: (row: PositionSummaryView) => number | null): PositionsKpi {
  const strategies = rows.filter((row) => row.kind === "strategy").length;
  const deposits = kpi(rows.filter((row) => row.kind !== "strategy"), read);
  return {
    ...deposits,
    coverage: strategies > 0 ? "partial" : deposits.coverage,
    excludedCount: deposits.excludedCount + strategies,
    excludedStrategyCount: strategies,
  };
}

export function summarizePositions(rows: PositionSummaryView[]): PositionsKpis {
  const open = rows.filter((row) => OPEN_STATUSES.has(row.status) || row.status === "unknown");
  return {
    count: {
      total: rows.length,
      open: rows.filter((row) => OPEN_STATUSES.has(row.status)).length,
      closed: rows.filter((row) => row.status === "closed").length,
      unknown: rows.filter((row) => row.status === "unknown").length,
      deposits: rows.filter((row) => row.kind === "deposit").length,
      strategies: rows.filter((row) => row.kind === "strategy").length,
    },
    netCapitalUsd: kpi(rows, (row) => row.netCapitalUsd),
    // Closed positions hold nothing now; their exit value is not current value.
    currentValueUsd: kpi(open, (row) => row.currentValueUsd),
    totalRewardsUsd: kpi(rows, (row) => row.totalRewardsUsd),
    impermanentLossUsd: depositOnlyKpi(rows, (row) => figureValue(row.impermanentLossUsd)),
    differenceVsHoldingUsd: depositOnlyKpi(rows, (row) => figureValue(row.differenceVsHoldingUsd)),
    realizedPnlUsd: kpi(rows, (row) => row.realizedPnlUsd),
    totalReturnUsd: kpi(rows, (row) => row.totalReturnUsd),
  };
}

export function buildPositionsListResponse(input: {
  walletAddress: string;
  chainId: number;
  analysisStatus: "ready" | "stale";
  request: PositionsListQuery;
  rows: PositionSummaryView[];
}): PositionsListResponse {
  const filtered = input.rows.filter((row) => matches(row, input.request)).sort(comparePositions(input.request.sort));
  const totalPages = Math.max(1, Math.ceil(filtered.length / input.request.pageSize));
  const page = Math.min(Math.max(1, input.request.page), totalPages);
  const start = (page - 1) * input.request.pageSize;

  const pools = new Map<string, string>();
  for (const row of input.rows) {
    if (row.poolId && row.poolLabel && !pools.has(row.poolId)) pools.set(row.poolId, row.poolLabel);
  }

  return {
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysisStatus: input.analysisStatus,
    totalPositionCount: input.rows.length,
    kindCounts: {
      deposits: input.rows.filter((row) => row.kind === "deposit").length,
      strategies: input.rows.filter((row) => row.kind === "strategy").length,
    },
    kpis: summarizePositions(filtered),
    availablePools: [...pools].map(([poolId, label]) => ({ poolId, label })).sort((a, b) => a.label.localeCompare(b.label)),
    availableProtocols: [...new Set(input.rows.flatMap((row) => (row.protocol ? [row.protocol] : [])))].sort(),
    items: filtered.slice(start, start + input.request.pageSize),
    page: { page, pageSize: input.request.pageSize, totalCount: filtered.length, totalPages },
  };
}

async function assertPositionsAccessible(input: { walletAddress: string; chainId: number }) {
  const { run, freshness, slices } = await readAnalysisStatusContext(input);
  const lastSuccessfulRunAt = freshness?.lastAnalyzedAt ?? run?.completedAt ?? null;
  const projected = projectAnalysisStatus({
    latestRunStatus: run?.status ?? null,
    lastSuccessfulRunAt,
    coverageReasons: run?.coverageReasonsJson ?? [],
    failedSliceCount: slices.filter((slice) => slice.status === "failed").length,
  });
  const readable = readableAnalysisStatus({ status: projected.status, lastSuccessfulRunAt });
  if (readable !== "ready" && readable !== "stale") throw new Error("POSITIONS_REQUEST_FAILED:ANALYSIS_REQUIRED");
  return readable;
}

const DEFAULT_ROW_DEPS = { findDepositSummaries, findStrategyExposures, getLiveSnapshot, peekLiveSnapshot, pendingContext, applyLivePositionBreakEven };

/** Spec 021: a strategy-only read never starts a live read, so without a cached snapshot it has no AERO price. */
export const STRATEGY_AERO_PRICE_NOT_CACHED = "strategy_aero_price_not_cached";
export type PositionRowDeps = typeof DEFAULT_ROW_DEPS;

/**
 * Every position of a wallet on one chain: the deposits screen's rows plus the strategies screen's rows. The live
 * overlay of open deposits runs only when deposit values can be shown (`liveDeposits`); a strategy detail or a
 * strategy-only list stays DB-only (FR-031) and still reads every row, so the unfiltered counts stay right. It only
 * reuses a snapshot another request already cached, for the AERO price of the strategies' break-even (spec 021).
 */
export async function readPositionRows(
  input: { walletAddress: string; chainId: number; liveDeposits?: boolean },
  deps: PositionRowDeps = DEFAULT_ROW_DEPS,
) {
  const scope = { walletAddress: input.walletAddress, chainId: input.chainId };
  const live = input.liveDeposits ?? true;
  const [deposits, strategies, depositSnapshot] = await Promise.all([
    deps.findDepositSummaries(scope),
    deps.findStrategyExposures(scope),
    live ? deps.getLiveSnapshot(scope).catch(() => null) : Promise.resolve(null),
  ]);
  // A strategy with a computed IL needs the current AERO price for its break-even status (spec 021 FR-004).
  const needsPrice = !live && strategies.some((row) => row.impermanentLossInputs?.ilUsd != null);
  const cachedSnapshot = needsPrice ? await deps.peekLiveSnapshot(scope).catch(() => null) : null;
  // The deposits screen's own pipeline, so a deposit shows the same AERO, asset and capital break-even here.
  const depositRows = live
    ? await deps.applyLivePositionBreakEven(
      applyAeroBreakEven(applyLiveDepositValues(deposits, depositSnapshot), {
        result: depositSnapshot,
        chainId: input.chainId,
        metadata: (await deps.pendingContext(depositSnapshot, input.chainId)).metadata,
      }),
      { result: depositSnapshot, chainId: input.chainId },
    )
    : deposits;
  const aeroPrice = !live && !cachedSnapshot
    ? { priceUsd: null, reasonCodes: [STRATEGY_AERO_PRICE_NOT_CACHED] }
    : liveAeroPrice(live ? depositSnapshot : cachedSnapshot, input.chainId);
  return [
    ...depositRows.map((row) => depositToPosition(row, input.chainId)),
    ...withoutCurrentValueWhenClosed(strategies).map((row) => strategyToPosition(row, input.chainId, aeroPrice)),
  ];
}

export async function getPositionsList(input: PositionsListRequest): Promise<PositionsListResponse> {
  const analysisStatus = await assertPositionsAccessible(input);
  const rows = await readPositionRows({ ...input, liveDeposits: input.kind !== "strategy" });
  return buildPositionsListResponse({ walletAddress: input.walletAddress, chainId: input.chainId, analysisStatus, request: input, rows });
}

export function findPosition(rows: PositionSummaryView[], positionKey: string, chainId: number) {
  const parsed = parsePositionKey(positionKey);
  // A key of another chain never matches: switching chain swaps the whole set (FR-018).
  if (!parsed || parsed.chainId !== chainId) return null;
  return rows.find((row) => row.positionKey === positionKey) ?? null;
}

export async function getPositionDetail(input: PositionDetailRequest): Promise<PositionDetailResponse> {
  const analysisStatus = await assertPositionsAccessible(input);
  const liveDeposits = parsePositionKey(input.positionKey)?.kind !== "strategy";
  const position = findPosition(await readPositionRows({ ...input, liveDeposits }), input.positionKey, input.chainId);
  if (!position) throw new Error("POSITIONS_REQUEST_FAILED:POSITION_NOT_FOUND");
  return { walletAddress: input.walletAddress, chainId: input.chainId, analysisStatus, position };
}
