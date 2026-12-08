import type { OverviewChartPoint } from "./overview.types";

/** A change of the locked AERO quantity that the analysis evidenced: positive locks more. */
export type LockQuantityChange = { eventId: string; occurredAt: Date; amount: number };

type GovernanceRow = {
  kind?: string;
  lockPanel?: { lifecycle?: Array<{ eventId: string; eventType: string; occurredAt: string; amountDelta: string | null }> };
};

const ADDS = new Set(["lock_created", "lock_increased", "rebase_claim"]);

/** Quantity changes from the accounted lock histories; merged histories repeat an event. */
export function lockQuantityChanges(rows: GovernanceRow[]): LockQuantityChange[] {
  const changes = new Map<string, LockQuantityChange>();
  for (const row of rows) {
    if (row.kind !== "lock") continue;
    for (const item of row.lockPanel?.lifecycle ?? []) {
      const sign = ADDS.has(item.eventType) ? 1 : item.eventType === "lock_withdrawn" ? -1 : 0;
      const amount = Number(item.amountDelta);
      if (!sign || !item.amountDelta || !Number.isFinite(amount)) continue;
      changes.set(item.eventId, { eventId: item.eventId, occurredAt: new Date(item.occurredAt), amount: sign * amount });
    }
  }
  return [...changes.values()];
}

/**
 * Adds the value of the locks to every point, so the series means what the net value
 * card means. The quantity at a past bucket is what is locked now minus what history
 * shows was locked after it, the same rule the idle balances follow.
 */
export function addLockValuesToPoints(input: {
  points: OverviewChartPoint[];
  bucketMs: number;
  lockedNow: number;
  changes: LockQuantityChange[];
  priceByBucket: Map<string, number>;
  /** The current point shows the live value the card shows. */
  current: { bucketTimestamp: string; valueUsd: number | null };
}): OverviewChartPoint[] {
  return input.points.map((point) => {
    const end = Date.parse(point.capturedAt) + input.bucketMs;
    const quantity = Math.max(input.changes
      .filter((change) => change.occurredAt.getTime() >= end)
      .reduce((sum, change) => sum - change.amount, input.lockedNow), 0);
    const price = input.priceByBucket.get(point.capturedAt);
    const lockValueUsd = point.capturedAt === input.current.bucketTimestamp && input.current.valueUsd !== null
      ? input.current.valueUsd
      : price === undefined ? null : quantity * price;
    return point.totalValueUsd === null || lockValueUsd === null
      ? point
      : { ...point, totalValueUsd: point.totalValueUsd + lockValueUsd };
  });
}
