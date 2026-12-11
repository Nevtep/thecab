/**
 * Maps the two existing read models into the shared position model (spec 019 FR-002, FR-003). Every field is
 * taken from its own read model unchanged; nothing is revalued, and a field the source leaves null stays
 * unavailable, never zero.
 */
import { SHARE_COST_UNKNOWN_REASON } from "@/server/analysis/engine-v2/materializers/dataview-materializers";
import { BREAK_EVEN_REASONS, computeAeroBreakEven, type AeroBreakEvenView } from "@/server/deposits/aeroBreakEven";
import { STRATEGY_IL_REASONS } from "@/server/strategies/strategyImpermanentLoss";
import { knownValueChangeUsd } from "@/server/deposits/depositReturn";
import { breakEvenPriceFigure } from "@/server/deposits/positionBreakEven";
import type { DepositSummaryView } from "@/server/deposits/deposits.types";
import {
  POSITION_REASONS,
  depositPositionKey,
  strategyPositionKey,
  type PositionStatus,
} from "@/server/positions/positions.contract";
import type { PositionFigure, PositionRangeShare, PositionSummaryView } from "@/server/positions/positions.types";
import { DECISION_SERVICE_REASONS } from "@/server/rebalance/decision.service";
import type { StrategyDetailView, StrategySummaryView } from "@/server/strategies/strategies.types";

function figure(value: number | null, reasonCodes: string[]): PositionFigure {
  return value === null ? { status: "unavailable", value: null, reasonCodes: [...new Set(reasonCodes)] } : { status: "available", value };
}

function unavailable(code: string): PositionFigure {
  return { status: "unavailable", value: null, reasonCodes: [code] };
}

function depositStatus(status: DepositSummaryView["status"]): PositionStatus {
  if (status === "open_active") return "open_in_range";
  return status;
}

/** FR-008a. The denominator waits for an on-chain check, so an in-range share is never computed. */
function depositRangeShare(row: DepositSummaryView): PositionRangeShare {
  if (row.status === "closed" || row.poolKind === "basic_stable" || row.poolKind === "basic_volatile") {
    return { status: "not_applicable", pct: null };
  }
  if (row.poolKind === "cl" && row.status === "open_out_of_range") return { status: "available", pct: 0, outOfRange: true };
  return { status: "unavailable", pct: null, reasonCodes: [POSITION_REASONS.rangeShareFormulaUnverified] };
}

/** The deposit's own asset or capital break-even (spec 018 FR-014, FR-015), as its screen shows it. */
function breakEvenPositionFigure(view: Parameters<typeof breakEvenPriceFigure>[0]): PositionFigure {
  const { value, reasonCodes } = breakEvenPriceFigure(view);
  return figure(value, reasonCodes);
}

function depositBreakEven(row: DepositSummaryView): AeroBreakEvenView {
  return row.aeroBreakEven ?? computeAeroBreakEven({
    basis: row.status === "closed" ? "realized" : "current",
    ilUsd: null,
    aeroClaimed: null,
    aeroPending: null,
    otherIncomeUsd: null,
    rewardsUsd: row.totalRewardsUsd,
    currentAeroPriceUsd: null,
    reasonCodes: [BREAK_EVEN_REASONS.inputsNotMaterialized],
  });
}

export function depositToPosition(row: DepositSummaryView, chainId: number): PositionSummaryView {
  const closed = row.status === "closed";
  const block = depositBreakEven(row);
  // The deposits screen shows a result only when its capital is evidenced (spec 010); the same rule holds here.
  const evidenced = knownValueChangeUsd(row) !== null;
  return {
    positionKey: depositPositionKey(row.depositId),
    kind: "deposit",
    chainId,
    label: row.positionLabel,
    poolId: row.poolId,
    poolLabel: row.poolLabel,
    poolMappingStatus: "confirmed",
    protocol: null,
    references: {
      depositId: row.depositId,
      tokenId: row.tokenId,
      poolKind: row.poolKind,
      strategyId: null,
      strategyExposureId: null,
      wrapperAddress: null,
      shareSymbol: null,
    },
    status: depositStatus(row.status),
    openedAt: row.openedAt,
    closedAt: row.closedAt,
    netCapitalUsd: row.capitalEnteredUsd - row.capitalWithdrawnUsd,
    // A closed deposit carries its exit value in `currentValueUsd`.
    currentValueUsd: closed ? null : row.currentValueUsd,
    closedValueUsd: closed ? row.currentValueUsd : null,
    currentValueAsOf: row.currentValueAsOf ?? null,
    totalRewardsUsd: row.totalRewardsUsd,
    realizedPnlUsd: row.realizedPnlUsd,
    unrealizedPnlUsd: row.unrealizedPnlUsd,
    totalReturnUsd: evidenced ? row.totalReturnUsd : null,
    totalReturnPct: row.totalReturnPct,
    estimatedAnnualizedReturnPct: row.estimatedAnnualizedReturnPct,
    rangeShare: depositRangeShare(row),
    statusBadge: !closed && row.poolKind === "cl" ? "applicable" : "not_applicable",
    aeroBreakEven: block,
    impermanentLossUsd: figure(block.ilUsd, block.reasonCodes),
    differenceVsHoldingUsd: figure(block.differenceVsHoldingUsd, block.reasonCodes),
    // The same figures the deposit screen shows (spec 018 FR-014, FR-015): one source, never recomputed here.
    assetBreakEvenPriceUsd: breakEvenPositionFigure(row.assetBreakEven),
    capitalBreakEvenPriceUsd: breakEvenPositionFigure(row.capitalBreakEven),
    coverageStatus: row.coverageStatus,
    confidence: row.confidence,
    coverageReasonCodes: row.coverageReasonCodes,
  };
}

const STRATEGY_ENTRY_EVENTS = new Set(["strategy_deposit", "strategy_share_receive", "strategy_baseline_transfer_in", "strategy_stake"]);
const STRATEGY_EXIT_EVENTS = new Set(["strategy_withdraw", "strategy_share_redeem", "strategy_close"]);

/** Dates of a strategy's first entry and, once closed, of its last exit, from its persisted lifecycle. */
function strategyDates(row: StrategySummaryView & { lifecycle?: StrategyDetailView["lifecycle"] }) {
  const lifecycle = row.lifecycle ?? [];
  const times = (types: Set<string>) => lifecycle.filter((event) => types.has(event.eventType)).map((event) => event.occurredAt).sort();
  return {
    openedAt: times(STRATEGY_ENTRY_EVENTS)[0] ?? null,
    closedAt: row.status === "closed" ? times(STRATEGY_EXIT_EVENTS).at(-1) ?? null : null,
  };
}

function strategyStatus(status: StrategySummaryView["status"]): PositionStatus {
  if (status === "active") return "open";
  return status;
}

type AeroPrice = { priceUsd: number | null; reasonCodes: string[] };
const NO_AERO_PRICE: AeroPrice = { priceUsd: null, reasonCodes: [BREAK_EVEN_REASONS.priceUnavailable] };

/**
 * Spec 021 FR-004, FR-005: the spec 018 blocks of a strategy from its persisted inputs and the current AERO
 * price. An open exposure's pending AERO is not read, so its claimed AERO is only a lower bound.
 */
function strategyBlocks(row: StrategySummaryView, price: AeroPrice) {
  const closed = row.status === "closed";
  const inputs = row.impermanentLossInputs;
  if (!inputs) {
    const code = POSITION_REASONS.strategyIlInputsNotMaterialized;
    return {
      aeroBreakEven: computeAeroBreakEven({
        basis: closed ? "realized" : "current", ilUsd: null, aeroClaimed: null, aeroPending: null, otherIncomeUsd: null,
        rewardsUsd: row.totalRewardsUsd, currentAeroPriceUsd: null, reasonCodes: [code],
      }),
      impermanentLossUsd: unavailable(code),
      differenceVsHoldingUsd: unavailable(code),
      assetBreakEvenPriceUsd: unavailable(code),
      capitalBreakEvenPriceUsd: unavailable(code),
    };
  }
  const block = computeAeroBreakEven({
    basis: closed ? "realized" : "current",
    ilUsd: inputs.ilUsd,
    aeroClaimed: inputs.aeroClaimed,
    aeroPending: null,
    pendingUnknown: !closed,
    otherIncomeUsd: inputs.otherIncomeUsd,
    // A subtotal of the priced rewards is not the rewards: the difference vs holding then stays unavailable.
    rewardsUsd: inputs.rewardsUsd,
    currentAeroPriceUsd: price.priceUsd,
    reasonCodes: [
      ...inputs.ilReasonCodes,
      ...inputs.reasonCodes,
      ...(inputs.rewardsUsd === null ? [STRATEGY_IL_REASONS.rewardsUnpriced] : []),
      ...(closed ? [] : [BREAK_EVEN_REASONS.pendingUnavailable]),
      ...price.reasonCodes,
    ],
  });
  const unsupported = inputs.ilReasonCodes.includes(STRATEGY_IL_REASONS.providerNotSupported) ? [STRATEGY_IL_REASONS.providerNotSupported] : [];
  const priceFigure = (code: string) => figure(null, [code, ...unsupported]);
  return {
    aeroBreakEven: block,
    impermanentLossUsd: figure(block.ilUsd, block.reasonCodes),
    differenceVsHoldingUsd: figure(block.differenceVsHoldingUsd, block.reasonCodes),
    // Spec 018 FR-014 and FR-015 need chain-scoped stablecoin legs (spec 018 open decision 6), as for deposits.
    assetBreakEvenPriceUsd: priceFigure(DECISION_SERVICE_REASONS.breakEvenNotImplemented),
    // A vault can hold several ranges and change them at any rebalance: an open one has no single value curve.
    capitalBreakEvenPriceUsd: priceFigure(closed ? DECISION_SERVICE_REASONS.breakEvenNotImplemented : STRATEGY_IL_REASONS.valueCurveUnknown),
  };
}

export function strategyToPosition(
  row: StrategySummaryView & { lifecycle?: StrategyDetailView["lifecycle"]; wrapperAddress?: string | null },
  chainId: number,
  /** The current AERO price, from a live read the request already made; never read here. */
  aeroPrice: AeroPrice = NO_AERO_PRICE,
): PositionSummaryView {
  const closed = row.status === "closed";
  const dates = strategyDates(row);
  return {
    positionKey: strategyPositionKey(chainId, row.strategyExposureId),
    kind: "strategy",
    chainId,
    label: row.strategyLabel,
    poolId: row.primaryPoolId,
    poolLabel: row.poolLabel,
    poolMappingStatus: row.poolMappingStatus,
    protocol: row.protocol,
    references: {
      depositId: null,
      tokenId: null,
      poolKind: null,
      strategyId: row.strategyId,
      strategyExposureId: row.strategyExposureId,
      wrapperAddress: row.wrapperAddress ?? null,
      shareSymbol: row.shareSymbol,
    },
    status: strategyStatus(row.status),
    openedAt: dates.openedAt,
    closedAt: dates.closedAt,
    // Unpriced transferred shares are missing from the deposited value, so the basis is unknown, not smaller
    // (the same rule as the strategy detail's deposited value).
    netCapitalUsd: row.coverageReasonCodes.includes(SHARE_COST_UNKNOWN_REASON) ? null : row.depositedValueUsd - row.withdrawnValueUsd,
    currentValueUsd: closed ? null : row.currentEstimatedValueUsd,
    closedValueUsd: closed ? row.closeValueUsd ?? null : null,
    currentValueAsOf: row.currentValueAsOf ?? null,
    totalRewardsUsd: row.totalRewardsUsd,
    realizedPnlUsd: row.realizedPnlUsd,
    unrealizedPnlUsd: row.unrealizedPnlUsd,
    totalReturnUsd: row.totalReturnUsd,
    totalReturnPct: row.totalReturnPct,
    estimatedAnnualizedReturnPct: row.estimatedAnnualizedReturnPct,
    rangeShare: { status: "not_applicable", pct: null },
    statusBadge: "not_applicable",
    // Spec 021: the spec 018 blocks from the exposure's own baskets.
    ...strategyBlocks(row, aeroPrice),
    coverageStatus: row.coverageStatus,
    confidence: row.confidence,
    coverageReasonCodes: row.coverageReasonCodes,
  };
}
