import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { CURRENT_VALUE_UNKNOWN_REASON } from "@/server/analysis/engine-v2/accounting/deposit-accounting";
import { depositDecomposition, hasWithdrawal, holdValueUsd, type DepositReturnLifecycle } from "@/server/deposits/depositReturn";
import type { DepositDetailView, DepositSummaryView } from "@/server/deposits/deposits.types";

import type { LiveSnapshot, LiveSnapshotResult } from "./snapshot";
import { valueBasicPosition } from "./valuation";

export const LIVE_VALUE_OVERLAY_REASON = "live_current_value";
export const LIVE_VALUE_STALE_REASON = "live_value_stale";
export const LIVE_VALUE_UNAVAILABLE_REASON = "live_value_unavailable";
/**
 * The analysis books the position open, but a live read that enumerated every position
 * of the wallet does not find it: the wallet no longer holds it and the stored history
 * is behind the chain. Nothing says how it left, so it stays open at its last analyzed
 * value, dated, until the wallet is analyzed again.
 */
export const LIVE_POSITION_NOT_HELD_REASON = "live_position_not_held";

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
  const held = heldPositionKeys(result);

  return rows.map((row) => {
    if (row.status === "closed") return row;
    const live = byDepositId.get(liveDepositKey(row.depositId));
    if (!snapshot || !live) {
      return held && !held.has(liveDepositKey(row.depositId)) ? withReason(persisted(row), LIVE_POSITION_NOT_HELD_REASON, true) : persisted(row);
    }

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

type Reasoned = { coverageStatus: string; coverageReasonCodes: string[] };

function flag<T extends Reasoned>(row: T, reason: string, partial: boolean): T {
  return {
    ...row,
    coverageStatus: partial ? "partial" : row.coverageStatus,
    coverageReasonCodes: row.coverageReasonCodes.includes(reason) ? row.coverageReasonCodes : [...row.coverageReasonCodes, reason],
  };
}

/** Position discovery failures: a deposit the wallet holds may be missing from the snapshot. */
const POSITION_DISCOVERY_FAILURE = /^(wallet_enumeration|staked_enumeration|gauge_discovery|enumeration_limit|position_read_failed)/;

/**
 * Every position identity the wallet holds, when a fresh read enumerated them all: concentrated
 * NFTs with or without liquidity, whether or not their pool or value resolved, and basic pool
 * shares. Null when the read is a last-good copy (it may predate a newer deposit) or partial,
 * so absence proves nothing.
 */
function heldPositionKeys(result: LiveSnapshotResult | null): Set<string> | null {
  if (result?.status !== "ok") return null;
  const { snapshot } = result;
  if ((snapshot.reasonCodes ?? []).some((code) => POSITION_DISCOVERY_FAILURE.test(code) || code.startsWith("basic_position"))) return null;
  return new Set([
    ...snapshot.positions.map((position) => `${position.chainId}:${position.positionManager.toLowerCase()}:${position.tokenId}`),
    ...(snapshot.basicPositions ?? []).map((position) => `${snapshot.chainId}:basic_amm:${position.pool.toLowerCase()}`),
  ]);
}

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
 * Pool current value = open deposits read live. Positions join a pool by its address.
 * What cannot be read completely keeps its persisted value, as does a booked strategy value:
 * strategies are history only and are never read live. Idle balance is never added:
 * it may already be inside a live position. Range and status do not depend on pricing, so they update on their own.
 */
export function applyLivePoolValues<T extends PoolRow>(rows: T[], result: LiveSnapshotResult | null): T[] {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  const stale = result?.status === "stale";
  const open = [...liveDeposits(snapshot)];
  const held = heldPositionKeys(result);
  const positionsIncomplete = !snapshot
    || snapshot.reasonCodes.some((code) => POSITION_DISCOVERY_FAILURE.test(code))
    || open.some(([, position]) => position.pool === null);

  return rows.map((row) => {
    const pool = row.poolAddress.toLowerCase();
    const deposits = (row.positions?.manualDeposits ?? []) as PoolDepositEntry[];
    const openDeposits = deposits.filter((deposit) => deposit.status !== "closed");
    const live = new Map(open.filter(([, position]) => position.pool === pool));
    const hasManual = openDeposits.length > 0 || live.size > 0;
    if (!hasManual) return row;
    const hasStrategy = row.currentStrategyValueUsd > 0;

    const positionsKnown = hasManual && !positionsIncomplete && openDeposits.every((deposit) => live.has(liveDepositKey(deposit.depositId)));
    const manualLive = positionsKnown && [...live.values()].every((position) => position.principalUsd !== null);
    const manualUsd = manualLive ? sumUsd([...live.values()].map((position) => (position.principalUsd ?? 0))) : row.currentManualValueUsd;
    const ranges = positionsKnown ? [...live.values()].flatMap((position) => (position.inRange === null ? [] : [position.inRange])) : [];
    const isInRange = ranges.length > 0 ? ranges.every(Boolean) : row.isInRange;
    const failed = !manualLive;
    const reason = failed ? LIVE_VALUE_UNAVAILABLE_REASON : stale ? LIVE_VALUE_STALE_REASON : LIVE_VALUE_OVERLAY_REASON;
    const notHeld = held !== null && openDeposits.some((deposit) => !held.has(liveDepositKey(deposit.depositId)));

    // A position the books do not have yet has no capital recorded: counting its value would read as gain.
    const booked = new Set(openDeposits.map((deposit) => liveDepositKey(deposit.depositId)));
    const allBooked = [...live.keys()].every((key) => booked.has(key));
    // Value change counts the open positions only: idle balance was already withdrawn capital.
    // A booked strategy value is not live, so it cannot be added to live ones.
    const manualReadable = positionsKnown && [...live.values()].every((position) => position.principalUsd !== null);
    const openValueUsd = sumUsd([...live.values()].map((position) => position.principalUsd ?? 0));
    const valueChangeUsd = row.valueChangeBasisKnown && !hasStrategy && allBooked && manualReadable
      ? openValueUsd + (row.capitalWithdrawnUsd ?? 0) - (row.capitalEnteredUsd ?? 0)
      : null;

    const flagged = flag(row, reason, failed || stale);
    return {
      ...(notHeld ? flag(flagged, LIVE_POSITION_NOT_HELD_REASON, true) : flagged),
      valueChangeUsd,
      impermanentLossUsd: !hasStrategy && manualReadable ? openImpermanentLossUsd(openDeposits, live, snapshot) : null,
      currentManualValueUsd: manualUsd,
      // Positions only: the idle balance is its own figure and may already be redeposited.
      currentAttributedValueUsd: Math.max(manualUsd + row.currentStrategyValueUsd, 0),
      // Mixed segments are dated by the oldest one, the persisted value.
      currentValueAsOf: failed || hasStrategy || !snapshot ? row.coveredEndDayUtc ?? null : snapshot.capturedAt,
      isInRange,
      status: ranges.length > 0 ? (isInRange ? "active" : "inactive") : row.status,
      positions: {
        ...row.positions,
        manualDeposits: deposits.map((deposit) => {
          const position = positionsKnown && deposit.status !== "closed" ? live.get(liveDepositKey(deposit.depositId)) : undefined;
          return position
            ? { ...deposit, valueUsd: manualLive ? position.principalUsd : deposit.valueUsd, isInRange: position.inRange ?? deposit.isInRange }
            : deposit;
        }),
      },
    };
  });
}

/**
 * Stored pools against the positions of one live read, the ones Overview shows:
 * what is open in the books but not held, what is held but not booked, and pools
 * whose shown manual value is not the sum of their live positions.
 */
export function compareLivePositions<T extends PoolRow & { poolId: string }>(
  rows: T[],
  result: LiveSnapshotResult | null,
) {
  if (!result || result.status === "unavailable") return ["live positions could not be read"];
  const failures = result.snapshot.reasonCodes.filter((code) => POSITION_DISCOVERY_FAILURE.test(code)
    || code.startsWith("basic_position"));
  if (failures.length > 0) return [`live positions were only partly read: ${failures.join(", ")}`];
  const live = liveDeposits(result.snapshot);
  const booked = rows.flatMap((row) => ((row.positions?.manualDeposits ?? []) as PoolDepositEntry[])
    .filter((deposit) => deposit.status !== "closed")
    .map((deposit) => deposit.depositId));
  const bookedKeys = new Set(booked.map(liveDepositKey));
  const values = applyLivePoolValues(rows, result).flatMap((row) => {
    const pool = row.poolAddress.toLowerCase();
    const held = [...live.values()].filter((position) => position.pool === pool).map((position) => position.principalUsd);
    if (held.some((value) => value === null)) return [`${row.poolId}: a live position has no value`];
    const liveUsd = sumUsd(held.map((value) => value!));
    // Only the manual part is read live; a booked strategy value is not a live position.
    return Math.abs(row.currentManualValueUsd - liveUsd) > 0.01
      ? [`${row.poolId}: pool shows ${row.currentManualValueUsd}, live positions are ${liveUsd}`]
      : [];
  });
  return [
    ...[...new Set(booked)].filter((id) => !live.has(liveDepositKey(id))).map((id) => `${id}: shown open but not held on-chain`),
    ...[...live.keys()].filter((key) => !bookedKeys.has(key)).map((key) => `${key}: held on-chain but not in the books`),
    ...values,
  ];
}
