import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { CURRENT_VALUE_UNKNOWN_REASON } from "@/server/analysis/engine-v2/accounting/deposit-accounting";
import { depositDecomposition, hasWithdrawal, holdValueUsd, type DepositReturnLifecycle } from "@/server/deposits/depositReturn";
import type { DepositDetailView, DepositSummaryView } from "@/server/deposits/deposits.types";

import type { LiveSnapshot, LiveSnapshotResult } from "./snapshot";
import { valueBasicPosition } from "./valuation";

export const LIVE_VALUE_OVERLAY_REASON = "live_current_value";
export const LIVE_VALUE_STALE_REASON = "live_value_stale";
export const LIVE_VALUE_UNAVAILABLE_REASON = "live_value_unavailable";

function withReason<T extends DepositSummaryView>(row: T, reason: string, partial: boolean): T {
  return {
    ...row,
    coverageStatus: partial ? "partial" : row.coverageStatus,
    coverageReasonCodes: row.coverageReasonCodes.includes(reason) ? row.coverageReasonCodes : [...row.coverageReasonCodes, reason],
  };
}

/** The persisted value kept as a fallback, dated with the last day the analysis covers. */
function persisted<T extends DepositSummaryView>(row: T): T {
  return { ...withReason(row, LIVE_VALUE_UNAVAILABLE_REASON, true), currentValueAsOf: row.coveredEndDayUtc };
}

type LiveDeposit = { pool: string | null; principalUsd: number | null; inRange: boolean | null };

/** A basic deposit is the wallet's shares of one pool, so later episodes read the same shares. */
const liveDepositKey = (depositId: string) => depositId.toLowerCase().replace(/^(\d+:basic_amm:0x[0-9a-f]{40}):\d+$/, "$1");

/** Open positions read live: concentrated ones by token id, basic ones by pool. */
function liveDeposits(snapshot: LiveSnapshot | null): Map<string, LiveDeposit> {
  if (!snapshot) return new Map();
  return new Map([
    ...snapshot.positions.filter((position) => !position.closed).map((position) => [
      `${position.chainId}:${position.positionManager.toLowerCase()}:${position.tokenId}`,
      { pool: position.pool?.toLowerCase() ?? null, principalUsd: position.valuation.principalUsd, inRange: position.inRange },
    ] as const),
    ...(snapshot.basicPositions ?? []).map((position) => [
      `${snapshot.chainId}:basic_amm:${position.pool.toLowerCase()}`,
      { pool: position.pool.toLowerCase(), principalUsd: valueBasicPosition(position, snapshot.tokenInfo ?? {}), inRange: null },
    ] as const),
  ]);
}

/**
 * Overlays current value and range onto open persisted rows, matched by the explicit deposit
 * identity `chainId:positionManager:tokenId` (token IDs repeat across position managers), or
 * `chainId:basic_amm:pool` for basic pools.
 * Capital and collected income stay as the analysis accounted them; the value change and the
 * returns that depend on the current value are recomputed from it. A row whose live value cannot be shown keeps the persisted one, flagged with its date.
 */
/**
 * Annualized over the capital-days up to the live read: those the analysis accounted,
 * plus the capital still in the position for the time since.
 */
function annualizedAt(row: DepositSummaryView, rewardsUsd: number, netCapitalUsd: number, capturedAt: string) {
  if (!row.averageCapitalUsd || !row.investedDays) return null;
  const elapsed = row.openedAt ? (Date.parse(capturedAt) - Date.parse(row.openedAt)) / 86_400_000 : row.investedDays;
  const since = Math.max(elapsed - row.investedDays, 0);
  const capitalDays = row.averageCapitalUsd * row.investedDays + Math.max(netCapitalUsd, 0) * since;
  return (rewardsUsd * 365) / capitalDays;
}

/** Return of an open deposit at its live value; untouched when its capital is not fully evidenced. */
function withLiveReturn<T extends DepositSummaryView>(row: T, valueUsd: number, snapshot: LiveSnapshot): T {
  // A successful live read answers "what is it worth", the only doubt this reason raises.
  const valueWasUnknown = row.coverageReasonCodes?.includes(CURRENT_VALUE_UNKNOWN_REASON) ?? false;
  const reasonCodes = (row.coverageReasonCodes ?? []).filter((code) => code !== CURRENT_VALUE_UNKNOWN_REASON);
  const covered = row.coverageStatus === "full"
    || (valueWasUnknown && reasonCodes.every((code) => code.startsWith("live_value")));
  if (!covered || !(row.capitalEnteredUsd > 0)) return row;
  const netCapitalUsd = row.capitalEnteredUsd - row.capitalWithdrawnUsd;
  const unrealizedPnlUsd = valueUsd - netCapitalUsd;
  const totalReturnUsd = row.totalRewardsUsd + row.realizedPnlUsd + unrealizedPnlUsd;
  const lifecycle = (row as T & { lifecycle?: DepositReturnLifecycle }).lifecycle ?? [];
  const holdUsd = hasWithdrawal(lifecycle)
    ? null
    : holdValueUsd(lifecycle, (token) => snapshot.tokenInfo?.[token]?.price?.usd ?? null);
  const accounted = (row as Partial<DepositDetailView>).decomposition;
  return {
    ...row,
    ...(valueWasUnknown ? { coverageStatus: "full", coverageReasonCodes: reasonCodes } : {}),
    unrealizedPnlUsd,
    totalReturnUsd,
    totalReturnPct: row.totalRewardsUsd / row.capitalEnteredUsd,
    estimatedAnnualizedReturnPct: annualizedAt(row, row.totalRewardsUsd, netCapitalUsd, snapshot.capturedAt),
    ...(accounted ? {
      decomposition: depositDecomposition({
        rewardsUsd: accounted.rewardsUsd,
        feesUsd: accounted.feesUsd,
        realizedPnlUsd: row.realizedPnlUsd,
        unrealizedPnlUsd,
        netCapitalUsd,
        holdUsd,
        unattributedReasonCodes: accounted.unattributedReasonCodes,
      }),
    } : {}),
  };
}

export function applyLiveDepositValues<T extends DepositSummaryView>(rows: T[], result: LiveSnapshotResult | null): T[] {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  const stale = result?.status === "stale";
  const byDepositId = liveDeposits(snapshot);

  return rows.map((row) => {
    if (row.status === "closed") return row;
    const live = byDepositId.get(liveDepositKey(row.depositId));
    if (!snapshot || !live) return persisted(row);

    const ranged: T = live.inRange === null
      ? row
      : { ...row, isInRange: live.inRange, status: live.inRange ? "open_active" : "open_out_of_range" };

    const principalUsd = live.principalUsd;
    if (principalUsd === null) return persisted(ranged);

    return {
      ...withReason(withLiveReturn(ranged, principalUsd, snapshot), stale ? LIVE_VALUE_STALE_REASON : LIVE_VALUE_OVERLAY_REASON, stale),
      currentValueUsd: principalUsd,
      currentValueAsOf: snapshot.capturedAt,
    };
  });
}

type PersistedExposure = { strategyExposureId: string; wrapperAddress?: string | null; status: string };

/**
 * Live strategy behind each active persisted exposure, matched by wrapper address. A wrapper with
 * several active exposures is left unmatched: the wallet balance cannot be split between them.
 */
function matchLiveStrategies(exposures: PersistedExposure[], result: LiveSnapshotResult | null) {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  const live = new Map((snapshot?.strategies ?? []).map((strategy) => [strategy.wrapperAddress.toLowerCase(), strategy]));
  const active = exposures.filter((exposure) => exposure.status === "active");
  const count = new Map<string, number>();
  for (const exposure of active) {
    const wrapper = exposure.wrapperAddress?.toLowerCase();
    if (wrapper) count.set(wrapper, (count.get(wrapper) ?? 0) + 1);
  }
  return new Map(active.flatMap((exposure) => {
    const wrapper = exposure.wrapperAddress?.toLowerCase();
    const match = wrapper && count.get(wrapper) === 1 ? live.get(wrapper) : undefined;
    return match && match.valueUsd !== null ? [[exposure.strategyExposureId, { ...match, valueUsd: match.valueUsd }] as const] : [];
  }));
}

type Reasoned = { coverageStatus: string; coverageReasonCodes: string[] };

function flag<T extends Reasoned>(row: T, reason: string, partial: boolean): T {
  return {
    ...row,
    coverageStatus: partial ? "partial" : row.coverageStatus,
    coverageReasonCodes: row.coverageReasonCodes.includes(reason) ? row.coverageReasonCodes : [...row.coverageReasonCodes, reason],
  };
}

type StrategyReturn = { depositedValueUsd?: number | null; totalReturnUsd?: number | null; totalReturnPct?: number | null };

/** The return moves by as much as the value did since the analysis; an unknown return stays unknown. */
function liveStrategyReturn(row: StrategyReturn & { currentEstimatedValueUsd: number | null }, valueUsd: number) {
  if (row.totalReturnUsd == null) return {};
  if (row.currentEstimatedValueUsd === null) return { totalReturnUsd: null, totalReturnPct: null };
  const totalReturnUsd = row.totalReturnUsd + valueUsd - row.currentEstimatedValueUsd;
  return { totalReturnUsd, totalReturnPct: row.depositedValueUsd ? totalReturnUsd / row.depositedValueUsd : null };
}

/** Overlays the current value of active strategy exposures and the return that depends on it. */
export function applyLiveStrategyValues<T extends PersistedExposure & Reasoned & StrategyReturn & {
  currentEstimatedValueUsd: number | null; displayValueUsd?: number | null; coveredEndDayUtc?: string | null; currentValueAsOf?: string | null;
}>(
  rows: T[],
  result: LiveSnapshotResult | null,
): T[] {
  const matched = matchLiveStrategies(rows, result);
  const stale = result?.status === "stale";
  return rows.map((row) => {
    if (row.status !== "active") return row;
    const live = matched.get(row.strategyExposureId);
    if (!live) return { ...flag(row, LIVE_VALUE_UNAVAILABLE_REASON, true), currentValueAsOf: row.coveredEndDayUtc ?? null };
    return {
      ...flag(row, stale ? LIVE_VALUE_STALE_REASON : LIVE_VALUE_OVERLAY_REASON, stale),
      ...liveStrategyReturn(row, live.valueUsd),
      currentEstimatedValueUsd: live.valueUsd,
      displayValueUsd: live.valueUsd,
      currentValueAsOf: result && result.status !== "unavailable" ? result.snapshot.capturedAt : null,
    };
  });
}

/** Position discovery failures: a deposit the wallet holds may be missing from the snapshot. */
const POSITION_DISCOVERY_FAILURE = /^(wallet_enumeration|staked_enumeration|gauge_discovery|enumeration_limit|position_read_failed)/;

type PoolRow = Reasoned & {
  poolAddress: string;
  status: string;
  isInRange: boolean | null;
  currentManualValueUsd: number;
  currentStrategyValueUsd: number;
  currentResidualValueUsd: number;
  currentAttributedValueUsd: number;
  coveredEndDayUtc?: string | null;
  currentValueAsOf?: string | null;
  valueChangeUsd?: number | null;
  valueChangeBasisKnown?: boolean;
  impermanentLossUsd?: number | null;
  capitalEnteredUsd?: number;
  capitalWithdrawnUsd?: number;
  positions?: { manualDeposits?: unknown[]; automatedStrategies?: unknown[] };
};

type PoolDepositEntry = {
  depositId: string;
  status: string;
  valueUsd: number | null;
  isInRange: boolean | null;
  holdLifecycle?: DepositReturnLifecycle | null;
};
type PoolStrategyEntry = { exposureId: string; valueUsd: number | null };

/**
 * Open positions against holding what was put in, both at the live prices. Null
 * unless every open deposit of the pool has its entry quantities and a live value.
 */
function openImpermanentLossUsd(deposits: PoolDepositEntry[], live: Map<string, LiveDeposit>, snapshot: LiveSnapshot | null) {
  if (deposits.length === 0 || deposits.length !== live.size) return null;
  let total = 0;
  for (const deposit of deposits) {
    const principalUsd = live.get(liveDepositKey(deposit.depositId))?.principalUsd ?? null;
    const holdUsd = deposit.holdLifecycle
      ? holdValueUsd(deposit.holdLifecycle, (token) => snapshot?.tokenInfo?.[token]?.price?.usd ?? null)
      : null;
    if (principalUsd === null || holdUsd === null) return null;
    total = sumUsd([total, principalUsd, -holdUsd]);
  }
  return total;
}

/**
 * Pool current value = open deposits and strategies read live. Positions join a pool by its address.
 * A segment that cannot be read completely keeps its persisted value. Idle balance is never added:
 * it may already be inside a live position. Range and status do not depend on pricing, so they update on their own.
 */
export function applyLivePoolValues<T extends PoolRow>(rows: T[], result: LiveSnapshotResult | null, exposures: PersistedExposure[]): T[] {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  const stale = result?.status === "stale";
  const matched = matchLiveStrategies(exposures, result);
  const open = [...liveDeposits(snapshot)];
  const positionsIncomplete = !snapshot
    || snapshot.reasonCodes.some((code) => POSITION_DISCOVERY_FAILURE.test(code))
    || open.some(([, position]) => position.pool === null);
  const strategiesIncomplete = !snapshot || snapshot.reasonCodes.some((code) => code.startsWith("strategy_"));

  return rows.map((row) => {
    const pool = row.poolAddress.toLowerCase();
    const deposits = (row.positions?.manualDeposits ?? []) as PoolDepositEntry[];
    const entries = (row.positions?.automatedStrategies ?? []) as PoolStrategyEntry[];
    const openDeposits = deposits.filter((deposit) => deposit.status !== "closed");
    const live = new Map(open.filter(([, position]) => position.pool === pool));
    const liveStrategies = (snapshot?.strategies ?? []).filter((strategy) => strategy.poolAddress?.toLowerCase() === pool);

    const hasManual = openDeposits.length > 0 || live.size > 0;
    const hasStrategy = entries.length > 0 || liveStrategies.length > 0;
    if (!hasManual && !hasStrategy) return row;

    const positionsKnown = hasManual && !positionsIncomplete && openDeposits.every((deposit) => live.has(liveDepositKey(deposit.depositId)));
    const manualLive = positionsKnown && [...live.values()].every((position) => position.principalUsd !== null);
    const strategyLive = hasStrategy && !strategiesIncomplete
      && entries.every((entry) => matched.get(entry.exposureId)?.poolAddress?.toLowerCase() === pool)
      && liveStrategies.every((strategy) => strategy.valueUsd !== null);

    const manualUsd = manualLive ? sumUsd([...live.values()].map((position) => (position.principalUsd ?? 0))) : row.currentManualValueUsd;
    const strategyUsd = strategyLive ? sumUsd(liveStrategies.map((strategy) => (strategy.valueUsd ?? 0))) : row.currentStrategyValueUsd;
    const ranges = positionsKnown ? [...live.values()].flatMap((position) => (position.inRange === null ? [] : [position.inRange])) : [];
    const isInRange = ranges.length > 0 ? ranges.every(Boolean) : row.isInRange;
    const failed = (hasManual && !manualLive) || (hasStrategy && !strategyLive);
    const reason = failed ? LIVE_VALUE_UNAVAILABLE_REASON : stale ? LIVE_VALUE_STALE_REASON : LIVE_VALUE_OVERLAY_REASON;

    // A position the books do not have yet has no capital recorded: counting its value would read as gain.
    const booked = new Set(openDeposits.map((deposit) => liveDepositKey(deposit.depositId)));
    const bookedWrappers = new Set(entries.flatMap((entry) => matched.get(entry.exposureId)?.wrapperAddress.toLowerCase() ?? []));
    const allBooked = [...live.keys()].every((key) => booked.has(key))
      && liveStrategies.every((strategy) => bookedWrappers.has(strategy.wrapperAddress.toLowerCase()));
    // Value change counts the open positions only: idle balance was already withdrawn capital.
    const strategiesReadable = !hasStrategy || (!strategiesIncomplete
      && entries.every((entry) => matched.get(entry.exposureId)?.poolAddress?.toLowerCase() === pool)
      && liveStrategies.every((strategy) => strategy.valueUsd !== null));
    const manualReadable = !hasManual || (positionsKnown && [...live.values()].every((position) => position.principalUsd !== null));
    const openValueUsd = sumUsd([
      ...[...live.values()].map((position) => position.principalUsd ?? 0),
      ...liveStrategies.map((strategy) => strategy.valueUsd ?? 0),
    ]);
    const valueChangeUsd = row.valueChangeBasisKnown && allBooked && manualReadable && strategiesReadable
      ? openValueUsd + (row.capitalWithdrawnUsd ?? 0) - (row.capitalEnteredUsd ?? 0)
      : null;

    return {
      ...flag(row, reason, failed || stale),
      valueChangeUsd,
      impermanentLossUsd: !hasStrategy && manualReadable ? openImpermanentLossUsd(openDeposits, live, snapshot) : null,
      currentManualValueUsd: manualUsd,
      currentStrategyValueUsd: strategyUsd,
      // Positions only: the idle balance is its own figure and may already be redeposited.
      currentAttributedValueUsd: Math.max(manualUsd + strategyUsd, 0),
      // Mixed segments are dated by the oldest one, the persisted value.
      currentValueAsOf: failed || !snapshot ? row.coveredEndDayUtc ?? null : snapshot.capturedAt,
      isInRange,
      status: ranges.length > 0 ? (isInRange ? "active" : "inactive") : row.status,
      positions: {
        manualDeposits: deposits.map((deposit) => {
          const position = positionsKnown && deposit.status !== "closed" ? live.get(liveDepositKey(deposit.depositId)) : undefined;
          return position
            ? { ...deposit, valueUsd: manualLive ? position.principalUsd : deposit.valueUsd, isInRange: position.inRange ?? deposit.isInRange }
            : deposit;
        }),
        automatedStrategies: entries.map((entry) => {
          const match = strategyLive ? matched.get(entry.exposureId) : undefined;
          return match ? { ...entry, valueUsd: match.valueUsd } : entry;
        }),
      },
    };
  });
}

/**
 * Stored pools against the positions of one live read, the ones Overview shows:
 * what is open in the books but not held, what is held but not booked, and pools
 * whose shown value is not the sum of their live positions.
 */
export function compareLivePositions<T extends PoolRow & { poolId: string }>(
  rows: T[],
  result: LiveSnapshotResult | null,
  exposures: PersistedExposure[],
) {
  if (!result || result.status === "unavailable") return ["live positions could not be read"];
  const failures = result.snapshot.reasonCodes.filter((code) => POSITION_DISCOVERY_FAILURE.test(code)
    || code.startsWith("strategy_") || code.startsWith("basic_position"));
  if (failures.length > 0) return [`live positions were only partly read: ${failures.join(", ")}`];
  const heldWrappers = new Set((result.snapshot.strategies ?? []).map((strategy) => strategy.wrapperAddress.toLowerCase()));
  const active = exposures.filter((exposure) => exposure.status === "active");
  const bookedWrappers = new Set(active.flatMap((exposure) => exposure.wrapperAddress?.toLowerCase() ?? []));
  const strategyGaps = [
    ...active.filter((exposure) => !exposure.wrapperAddress || !heldWrappers.has(exposure.wrapperAddress.toLowerCase()))
      .map((exposure) => `${exposure.strategyExposureId}: strategy shown open but not held on-chain`),
    ...[...heldWrappers].filter((wrapper) => !bookedWrappers.has(wrapper)).map((wrapper) => `${wrapper}: strategy held on-chain but not in the books`),
  ];
  const live = liveDeposits(result.snapshot);
  const booked = rows.flatMap((row) => ((row.positions?.manualDeposits ?? []) as PoolDepositEntry[])
    .filter((deposit) => deposit.status !== "closed")
    .map((deposit) => deposit.depositId));
  const bookedKeys = new Set(booked.map(liveDepositKey));
  const values = applyLivePoolValues(rows, result, exposures).flatMap((row) => {
    const pool = row.poolAddress.toLowerCase();
    const held = [
      ...[...live.values()].filter((position) => position.pool === pool).map((position) => position.principalUsd),
      ...(result.snapshot.strategies ?? []).filter((strategy) => strategy.poolAddress?.toLowerCase() === pool).map((strategy) => strategy.valueUsd),
    ];
    if (held.some((value) => value === null)) return [`${row.poolId}: a live position has no value`];
    const liveUsd = sumUsd(held.map((value) => value!));
    return Math.abs(row.currentAttributedValueUsd - liveUsd) > 0.01
      ? [`${row.poolId}: pool shows ${row.currentAttributedValueUsd}, live positions are ${liveUsd}`]
      : [];
  });
  return [
    ...[...new Set(booked)].filter((id) => !live.has(liveDepositKey(id))).map((id) => `${id}: shown open but not held on-chain`),
    ...[...live.keys()].filter((key) => !bookedKeys.has(key)).map((key) => `${key}: held on-chain but not in the books`),
    ...strategyGaps,
    ...values,
  ];
}
