/**
 * View models of the Positions view (spec 019). Every figure comes from the server; this module only formats
 * it, and keeps `unavailable` (a dash with its reasons) apart from `not_applicable` (the marker).
 */
import { formatDatedValue } from "@/features/deposits/deposits.mappers";
import { markEstimated } from "@/features/strategies/strategies.mappers";
import type { PositionsUrlState } from "@/features/positions/positions.urlState";
import type { PositionsTableColumnKey } from "@/features/positions/positions.viewPrefs";
import { formatDate, formatPercent, formatSignedPercent, formatSignedUsd, formatTokenPriceUsd, formatUsd } from "@/i18n/formatters";
import type { PositionsSort } from "@/server/positions/positions.contract";
import type {
  PositionFigure,
  PositionsKpi,
  PositionsKpis,
  PositionsListResponse,
  PositionSummaryView,
} from "@/server/positions/positions.types";

export type Translate = (key: string, options?: Record<string, unknown>) => string;

export type PositionCell =
  | { kind: "value"; text: string; secondary?: string; tone?: "positive" | "negative" | "neutral" }
  | { kind: "unavailable"; text: "—"; reasons: string[] }
  | { kind: "not_applicable"; text: string };

export type PositionRowViewModel = {
  positionKey: string;
  position: PositionSummaryView;
  /** Set when the spec 020 badge applies (FR-008b): the deposit whose badge the cell shows. */
  statusBadgeDepositId: string | null;
  cells: Record<Exclude<PositionsTableColumnKey, "coverage" | "confidence">, PositionCell>;
};

const DASH = "—" as const;

function reasonTexts(codes: string[], t: Translate) {
  return [...new Set(codes)].map((code) => t(`coverage:reasons.${code}`));
}

function tone(value: number) {
  return value > 0 ? "positive" as const : value < 0 ? "negative" as const : "neutral" as const;
}

function value(text: string, extra: { secondary?: string; tone?: "positive" | "negative" | "neutral" } = {}): PositionCell {
  return { kind: "value", text, ...extra };
}

function unavailable(reasons: string[] = []): PositionCell {
  return { kind: "unavailable", text: DASH, reasons };
}

function notApplicable(t: Translate): PositionCell {
  return { kind: "not_applicable", text: t("positions:cell.notApplicable") };
}

function usd(amount: number | null, locale: string): PositionCell {
  return amount === null ? unavailable() : value(formatUsd(amount, locale));
}

function signedUsd(amount: number | null, locale: string): PositionCell {
  return amount === null ? unavailable() : value(formatSignedUsd(amount, locale), { tone: tone(amount) });
}

function figure(input: PositionFigure, locale: string, t: Translate): PositionCell {
  if (input.status === "not_applicable") return notApplicable(t);
  if (input.status === "unavailable") return unavailable(reasonTexts(input.reasonCodes, t));
  return value(formatSignedUsd(input.value, locale), { tone: tone(input.value) });
}

function day(at: string | null, locale: string): PositionCell {
  return at ? value(formatDate(at, locale)) : value(DASH);
}

function typeLabel(position: PositionSummaryView, t: Translate) {
  if (position.kind === "deposit") return t("positions:type.deposit");
  return position.protocol ? `${t("positions:type.strategy")} · ${t(`positions:protocol.${position.protocol}`)}` : t("positions:type.strategy");
}

function valueCell(position: PositionSummaryView, locale: string, t: Translate): PositionCell {
  if (position.status === "closed") {
    return position.closedValueUsd === null ? unavailable() : value(formatUsd(position.closedValueUsd, locale), { secondary: t("positions:value.closed") });
  }
  if (position.currentValueUsd === null) return unavailable(reasonTexts(position.coverageReasonCodes.filter((code) => code.startsWith("live_value")), t));
  const dated = formatDatedValue({ currentValueAsOf: position.currentValueAsOf, coverageReasonCodes: position.coverageReasonCodes }, locale);
  return value(formatUsd(position.currentValueUsd, locale), dated ? { secondary: t("positions:value.asOf", { value: dated }) } : {});
}

function rangeShareCell(position: PositionSummaryView, locale: string, t: Translate): PositionCell {
  const share = position.rangeShare;
  if (share.status === "not_applicable") return notApplicable(t);
  if (share.status === "unavailable") return unavailable(reasonTexts(share.reasonCodes, t));
  return value(formatPercent(share.pct, locale), share.outOfRange ? { secondary: t("positions:rangeShare.outOfRange") } : {});
}

function aeroBreakEvenCell(position: PositionSummaryView, locale: string, t: Translate): PositionCell {
  const block = position.aeroBreakEven;
  if (block.status === "unavailable") return unavailable(reasonTexts(block.reasonCodes, t));
  if (block.status === "covered_by_other_income") return value(t("deposits:aeroBreakEven.anyPrice"), { tone: "positive" });
  if (block.status === "no_aero" || block.breakEvenPriceUsd === null) return value(t("deposits:aeroBreakEven.status.no_aero"), { tone: "negative" });
  return value(formatTokenPriceUsd(block.breakEvenPriceUsd, locale), {
    tone: block.status === "covered" ? "positive" : "negative",
    secondary: t(`deposits:aeroBreakEven.status.${block.status}`),
  });
}

export function mapPositionRow(position: PositionSummaryView, locale: string, t: Translate): PositionRowViewModel {
  // A strategy figure resting on the estimated cost of transferred shares keeps the "≈" mark (spec 012).
  const mark = (formatted: string) => markEstimated(formatted, position);
  const totalReturn = position.totalReturnUsd === null
    ? unavailable()
    : value(mark(formatSignedUsd(position.totalReturnUsd, locale)), {
      tone: tone(position.totalReturnUsd),
      ...(position.totalReturnPct === null ? {} : { secondary: mark(formatSignedPercent(position.totalReturnPct, locale)) }),
    });
  const netCapital = position.netCapitalUsd === null ? unavailable() : value(mark(formatUsd(position.netCapitalUsd, locale)));
  return {
    positionKey: position.positionKey,
    position,
    statusBadgeDepositId: position.statusBadge === "applicable" ? position.references.depositId : null,
    cells: {
      position: value(position.label),
      type: value(typeLabel(position, t)),
      pool: position.poolLabel ? value(position.poolLabel) : unavailable([t("positions:pool.unavailable")]),
      status: position.status === "unknown"
        ? { kind: "value", text: t("positions:status.unknown"), secondary: reasonTexts(position.coverageReasonCodes, t)[0] }
        : value(t(`positions:status.${position.status}`)),
      opened: day(position.openedAt, locale),
      closed: day(position.closedAt, locale),
      netCapital,
      value: valueCell(position, locale, t),
      rangeShare: rangeShareCell(position, locale, t),
      statusBadge: position.statusBadge === "applicable" ? value("") : notApplicable(t),
      rewards: usd(position.totalRewardsUsd, locale),
      impermanentLoss: figure(position.impermanentLossUsd, locale, t),
      differenceVsHolding: figure(position.differenceVsHoldingUsd, locale, t),
      realizedPnl: signedUsd(position.realizedPnlUsd, locale),
      unrealizedPnl: signedUsd(position.unrealizedPnlUsd, locale),
      totalReturn,
      estimatedApr: position.estimatedAnnualizedReturnPct === null ? unavailable() : value(formatPercent(position.estimatedAnnualizedReturnPct, locale)),
      aeroBreakEven: aeroBreakEvenCell(position, locale, t),
    },
  };
}

export type PositionsKpiViewModel = { key: string; label: string; value: string; meta: string; partial: boolean };

function kpiItem(key: string, kpi: PositionsKpi, format: (amount: number) => string, t: Translate): PositionsKpiViewModel {
  const partial = kpi.coverage === "partial";
  return {
    key,
    label: t(`positions:kpis.${key}`),
    // Never a confident total when coverage is partial: the meta says what the figure includes and excludes.
    value: kpi.value === null ? DASH : format(kpi.value),
    meta: kpi.excludedStrategyCount
      // Spec 021 FR-008: strategy IL is per position only; the total says it leaves strategies out.
      ? t("positions:kpis.excludesStrategies", { included: kpi.includedCount, excluded: kpi.excludedCount, strategies: kpi.excludedStrategyCount })
      : partial ? t("positions:kpis.partial", { included: kpi.includedCount, excluded: kpi.excludedCount }) : t("positions:kpis.full"),
    partial,
  };
}

/** FR-009. The wallet-wide AERO break-even lives on the Overview (FR-009a), not here. */
export function mapPositionsKpis(kpis: PositionsKpis, locale: string, t: Translate): PositionsKpiViewModel[] {
  const money = (amount: number) => formatUsd(amount, locale);
  const signed = (amount: number) => formatSignedUsd(amount, locale);
  return [
    {
      key: "count",
      label: t("positions:kpis.count"),
      value: String(kpis.count.total),
      meta: t("positions:kpis.countMeta", { open: kpis.count.open, closed: kpis.count.closed, deposits: kpis.count.deposits, strategies: kpis.count.strategies }),
      partial: false,
    },
    kpiItem("netCapital", kpis.netCapitalUsd, money, t),
    kpiItem("currentValue", kpis.currentValueUsd, money, t),
    kpiItem("rewards", kpis.totalRewardsUsd, money, t),
    kpiItem("impermanentLoss", kpis.impermanentLossUsd, signed, t),
    kpiItem("differenceVsHolding", kpis.differenceVsHoldingUsd, signed, t),
    kpiItem("realizedPnl", kpis.realizedPnlUsd, signed, t),
    kpiItem("totalReturn", kpis.totalReturnUsd, signed, t),
  ];
}

export type PositionsFilterChip = { key: "kind" | "status" | "protocol" | "pool" | "dates" | "returnSign" | "coverage" | "search"; label: string };

export function activeFilterChips(state: PositionsUrlState, pools: Array<{ poolId: string; label: string }>, t: Translate): PositionsFilterChip[] {
  const chips: PositionsFilterChip[] = [];
  const chip = (key: PositionsFilterChip["key"], label: string, text: string) => chips.push({ key, label: `${label}: ${text}` });
  if (state.kind !== "all") chip("kind", t("positions:filters.kind.label"), t(`positions:filters.kind.${state.kind}`));
  if (state.status !== "open") {
    const depositsOnly = state.status === "open_in_range" || state.status === "open_out_of_range" ? ` ${t("positions:filters.depositsOnly")}` : "";
    chip("status", t("positions:filters.status.label"), `${t(`positions:filters.status.${state.status}`)}${depositsOnly}`);
  }
  if (state.protocol !== "all") chip("protocol", t("positions:filters.protocol.label"), `${t(`positions:protocol.${state.protocol}`)} ${t("positions:filters.strategiesOnly")}`);
  if (state.poolId) chip("pool", t("positions:filters.pool"), pools.find((pool) => pool.poolId === state.poolId)?.label ?? state.poolId);
  if (state.from || state.to) chip("dates", t("positions:filters.dates.label"), `${state.from ?? "…"} – ${state.to ?? "…"}`);
  if (state.returnSign !== "all") chip("returnSign", t("positions:filters.returnSign.label"), t(`positions:filters.returnSign.${state.returnSign}`));
  if (state.coverage !== "all") chip("coverage", t("positions:filters.coverage.label"), t(`coverage:level.${state.coverage}`));
  if (state.search) chip("search", t("positions:filters.search"), state.search);
  return chips;
}

export type PositionsEmptyState = "no_positions" | "no_strategy" | "filtered" | null;

/** FR-028. "No analyzed activity" is the locked screen state. */
export function derivePositionsEmptyState(
  response: Pick<PositionsListResponse, "totalPositionCount" | "kindCounts"> & { itemCount: number },
  state: PositionsUrlState,
): PositionsEmptyState {
  if (response.itemCount > 0) return null;
  if (response.totalPositionCount === 0) return "no_positions";
  if (state.kind === "strategy" && response.kindCounts.strategies === 0) return "no_strategy";
  return "filtered";
}

export type PositionsScreenState = "loading" | "locked" | "error" | "ready";

/** FR-027: locked until the wallet has a successful analysis on the active chain. */
export function derivePositionsScreenState(input: {
  isWalletReady: boolean;
  analysisStatus: string | null | undefined;
  analysisStatusIsLoading: boolean;
  listIsLoading: boolean;
  listErrorCode: string | null;
}): PositionsScreenState {
  if (!input.isWalletReady || input.analysisStatusIsLoading) return "loading";
  if (input.analysisStatus && input.analysisStatus !== "ready" && input.analysisStatus !== "stale") return "locked";
  if (input.listErrorCode) return input.listErrorCode === "analysis_required" ? "locked" : "error";
  if (input.listIsLoading) return "loading";
  return "ready";
}

export function cellText(cell: PositionCell) {
  if (cell.kind === "unavailable") return cell.reasons.length > 0 ? `${DASH} (${cell.reasons.join("; ")})` : DASH;
  if (cell.kind === "value" && cell.secondary) return `${cell.text} · ${cell.secondary}`;
  return cell.text;
}

export type PositionDetailViewModel = {
  title: string;
  header: Array<{ key: string; label: string; value: string }>;
  results: Array<{ key: string; label: string; value: string }>;
  aeroBreakEven: PositionSummaryView["aeroBreakEven"];
  /** Spec 021 FR-010: what a strategy's figure vs holding includes; null for deposits. */
  strategyResultNote: string | null;
};

/** Shared header and results block of the detail (FR-015), built from the same cells as the list row (FR-016). */
export function mapPositionDetail(position: PositionSummaryView, locale: string, t: Translate): PositionDetailViewModel {
  const { cells } = mapPositionRow(position, locale, t);
  const refs = position.references;
  const item = (key: string, label: string, text: string) => ({ key, label, value: text });
  const header = [
    item("type", t("positions:type.label"), cells.type.text),
    item("pool", t("positions:detail.header.pool"), cellText(cells.pool)),
    item("status", t("positions:detail.header.status"), cellText(cells.status)),
    item("opened", t("positions:detail.header.opened"), cells.opened.text),
    ...(position.closedAt ? [item("closed", t("positions:detail.header.closed"), cells.closed.text)] : []),
    ...(position.kind === "deposit"
      ? [item("reference", t("positions:detail.header.tokenId"), refs.tokenId ?? DASH)]
      : [
        item("strategyExposure", t("positions:detail.header.strategyExposure"), refs.strategyExposureId ?? DASH),
        ...(refs.strategyId && refs.strategyId !== refs.strategyExposureId ? [item("strategy", t("positions:detail.header.strategy"), refs.strategyId)] : []),
        ...(refs.wrapperAddress ? [item("wrapper", t("positions:detail.header.wrapper"), refs.wrapperAddress)] : []),
      ]),
    // The label already says "closed"; a current value keeps its "As of" age when the live read fell back.
    item("value", t(position.status === "closed" ? "positions:detail.header.closedValue" : "positions:detail.header.currentValue"), cellText(position.status === "closed" ? value(cells.value.text) : cells.value)),
    item("totalReturn", t("positions:detail.header.totalReturn"), cellText(cells.totalReturn)),
    item("coverage", t("positions:detail.header.coverage"), t(`coverage:level.${position.coverageStatus}`)),
    item("confidence", t("positions:detail.header.confidence"), t(`coverage:confidence.${position.confidence}`)),
  ];
  const results = [
    item("netCapital", t("positions:columns.netCapital"), cellText(cells.netCapital)),
    item("rewards", t("positions:columns.rewards"), cellText(cells.rewards)),
    item("impermanentLoss", t("positions:columns.impermanentLoss"), cellText(cells.impermanentLoss)),
    item("differenceVsHolding", t("positions:columns.differenceVsHolding"), cellText(cells.differenceVsHolding)),
    item("realizedPnl", t("positions:columns.realizedPnl"), cellText(cells.realizedPnl)),
    item("unrealizedPnl", t("positions:columns.unrealizedPnl"), cellText(cells.unrealizedPnl)),
    item("totalReturn", t("positions:columns.totalReturn"), cellText(cells.totalReturn)),
    item("estimatedApr", t("positions:columns.estimatedApr"), cellText(cells.estimatedApr)),
    item("assetBreakEven", t("positions:detail.assetBreakEven"), cellText(figureCell(position.assetBreakEvenPriceUsd, locale, t))),
    item("capitalBreakEven", t("positions:detail.capitalBreakEven"), cellText(figureCell(position.capitalBreakEvenPriceUsd, locale, t))),
  ];
  return {
    title: position.label,
    header,
    results,
    aeroBreakEven: position.aeroBreakEven,
    strategyResultNote: position.kind === "strategy" ? t("positions:detail.strategyResultNote") : null,
  };
}

/** A price figure (asset or capital break-even); never derived here. */
function figureCell(input: PositionFigure, locale: string, t: Translate): PositionCell {
  if (input.status === "not_applicable") return notApplicable(t);
  if (input.status === "unavailable") return unavailable(reasonTexts(input.reasonCodes, t));
  return value(formatTokenPriceUsd(input.value, locale));
}

/** The range share line shown with the deposit's range indicator (FR-015). */
export function rangeShareText(position: PositionSummaryView, locale: string, t: Translate) {
  return position.kind === "deposit" ? `${t("positions:detail.results.rangeShare")}: ${cellText(rangeShareCell(position, locale, t))}` : null;
}

/** Columns whose header sorts the merged set on the server, with the named sort field each maps to (FR-020). */
export const POSITIONS_SORTABLE_COLUMNS = {
  opened: "opened",
  value: "value",
  totalReturn: "return",
  coverage: "coverage",
} as const satisfies Partial<Record<PositionsTableColumnKey, string>>;

type SortableColumn = keyof typeof POSITIONS_SORTABLE_COLUMNS;

export function positionsSortingFromSort(sort: PositionsSort): Array<{ id: SortableColumn; desc: boolean }> {
  const [field, direction] = sort.split("_") as [string, string];
  const column = (Object.keys(POSITIONS_SORTABLE_COLUMNS) as SortableColumn[]).find((key) => POSITIONS_SORTABLE_COLUMNS[key] === field);
  return column ? [{ id: column, desc: direction === "desc" }] : [];
}

export function positionsSortFromSorting(sorting: Array<{ id: string; desc: boolean }>): PositionsSort | null {
  const first = sorting[0];
  if (!first || !(first.id in POSITIONS_SORTABLE_COLUMNS)) return null;
  return `${POSITIONS_SORTABLE_COLUMNS[first.id as SortableColumn]}_${first.desc ? "desc" : "asc"}` as PositionsSort;
}
