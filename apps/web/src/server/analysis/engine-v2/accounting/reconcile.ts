import { eventEffect } from "./event-effects";

/** Rounding tolerance of the persisted USD numbers. */
const TOLERANCE_USD = 0.01;

export type ReconcileInput = {
  pools: Array<{ poolId: string; currentAttributedValueUsd: number; totalRewardsUsd: number }>;
  deposits: Array<{
    depositId: string; poolId: string | null; status: string; coverageStatus: string; currentValueUsd: number;
    totalRewardsUsd: number; capitalEnteredUsd: number; capitalWithdrawnUsd: number; totalReturnUsd: number;
  }>;
  strategies: Array<{ strategyExposureId: string; primaryPoolId: string | null; status: string; currentEstimatedValueUsd: number | null; totalRewardsUsd: number }>;
  events: Array<{ id?: string | null; eventType: string; eventFamily?: string; metadataJson?: unknown }>;
  /** Event ids of each position's lifecycle, one list per position. */
  positionEventIds: string[][];
  rewardEventIds: string[];
  /** Event id of every cash flow and of every lock history entry, repeats included. */
  cashFlowEventIds: string[];
  governanceEventIds: string[];
};

const isCashEvent = (event: ReconcileInput["events"][number]) =>
  event.eventFamily === "swap" || /^(swap|cash_in|cash_out|native_transfer_|bridge_transfer_)/.test(event.eventType);

const differs = (left: number, right: number) => Math.abs(left - right) > TOLERANCE_USD;

type StoredLockRow = {
  kind?: string;
  lockPanel?: { supersededByLockExposureId?: string | null; lifecycle?: Array<{ eventId?: string | null }> };
};

/** Events in the stored lock histories. A migrated lock's history is copied by its successor, so it is left out. */
export function lockHistoryEventIds(rows: StoredLockRow[]) {
  return rows.filter((row) => row.kind === "lock" && !row.lockPanel?.supersededByLockExposureId)
    .flatMap((row) => (row.lockPanel?.lifecycle ?? []).flatMap((item) => item.eventId ?? []));
}

export function reconcileAccounting(input: ReconcileInput) {
  // Persisted strategy rows name their pool `primaryPoolId`.
  const strategies = input.strategies.map((row) => ({ ...row, poolId: row.primaryPoolId }));
  const byPool = <T extends { poolId: string | null }>(rows: T[], poolId: string, value: (row: T) => number) =>
    rows.filter((row) => row.poolId === poolId).reduce((sum, row) => sum + value(row), 0);

  const poolValue = input.pools.flatMap((pool) => {
    const positions = byPool(input.deposits, pool.poolId, (row) => row.status === "closed" ? 0 : row.currentValueUsd)
      + byPool(strategies, pool.poolId, (row) => row.status === "closed" ? 0 : row.currentEstimatedValueUsd ?? 0);
    return differs(pool.currentAttributedValueUsd, positions)
      ? [`${pool.poolId}: pool ${pool.currentAttributedValueUsd} != positions ${positions}`]
      : [];
  });
  const poolRewards = input.pools.flatMap((pool) => {
    const owned = byPool(input.deposits, pool.poolId, (row) => row.totalRewardsUsd)
      + byPool(strategies, pool.poolId, (row) => row.totalRewardsUsd);
    return differs(pool.totalRewardsUsd, owned)
      ? [`${pool.poolId}: pool rewards ${pool.totalRewardsUsd} != deposits + strategies ${owned}`]
      : [];
  });
  // Capital in - capital out + change in value = current value, on fully evidenced deposits.
  const depositValue = input.deposits.flatMap((deposit) => {
    if (deposit.coverageStatus !== "full" || deposit.capitalEnteredUsd <= 0) return [];
    const valueNow = deposit.status === "closed" ? 0 : deposit.currentValueUsd;
    const change = deposit.totalReturnUsd - deposit.totalRewardsUsd;
    const expected = deposit.capitalEnteredUsd - deposit.capitalWithdrawnUsd + change;
    return differs(expected, valueNow) ? [`${deposit.depositId}: capital and change give ${expected}, value is ${valueNow}`] : [];
  });
  const accounts = new Map<string, number>();
  for (const ids of input.positionEventIds) {
    for (const id of new Set(ids)) accounts.set(id, (accounts.get(id) ?? 0) + 1);
  }
  const rewarded = new Set(input.rewardEventIds);
  const singleAccount = input.events.flatMap((event) => {
    const effect = eventEffect(event.eventType);
    if (!event.id || effect === "neutral" || effect === "custody_change") return [];
    const count = accounts.get(event.id) ?? 0;
    const income = effect === "fee_income" || effect === "reward_income";
    return count === 1 || (count === 0 && income && rewarded.has(event.id))
      ? []
      : [`${event.id} (${event.eventType}): in ${count} positions`];
  });

  const cashBooked = new Set(input.cashFlowEventIds);
  const cashEvents = input.events.flatMap((event) =>
    event.id && isCashEvent(event) && !cashBooked.has(event.id) ? [`${event.id} (${event.eventType}): not in cash flows`] : []);
  const history = new Map<string, number>();
  for (const id of input.governanceEventIds) history.set(id, (history.get(id) ?? 0) + 1);
  const governanceEvents = input.events.flatMap((event) => {
    if (!event.id || event.eventFamily !== "governance") return [];
    // A Relay pays its holder, not a lock: only a payout the wallet received is booked, as a reward.
    if (event.eventType === "governance_relay_reward_claim") {
      const received = Boolean((event.metadataJson as { rewardItems?: unknown } | null | undefined)?.rewardItems);
      const booked = input.rewardEventIds.filter((id) => id === event.id).length;
      return !received || booked === 1 ? [] : [`${event.id} (${event.eventType}): ${booked} times in the rewards`];
    }
    const count = history.get(event.id) ?? 0;
    // One transfer can move several locks, each with its own history entry.
    return count === 1 || (count > 1 && event.eventType.endsWith("_by_transfer"))
      ? []
      : [`${event.id} (${event.eventType}): ${count} times in the lock history`];
  });

  return [
    { invariant: "pool value equals its stored positions", failures: poolValue },
    { invariant: "pool rewards equal deposit plus strategy rewards", failures: poolRewards },
    { invariant: "capital in - capital out + value change = current value", failures: depositValue },
    { invariant: "every position event is in exactly one account", failures: singleAccount },
    { invariant: "every swap and cash event is in cash flows", failures: cashEvents },
    { invariant: "every governance event is once in the lock history", failures: governanceEvents },
  ];
}
