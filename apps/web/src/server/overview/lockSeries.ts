import { listProtocolContracts, lookupProtocolContract } from "@/server/protocols/registry";

import type { OverviewChartPoint } from "./overview.types";

/** A change of the locked AERO quantity that the analysis evidenced: positive locks more. */
export type LockQuantityChange = { eventId: string; occurredAt: Date; amount: number; tokenAddress: string };

type GovernanceRow = {
  kind?: string;
  lockPanel?: { lockExposureId?: string | null; lifecycle?: Array<{ eventId: string; eventType: string; occurredAt: string; amountDelta: string | null }> };
};

const ADDS = new Set(["lock_created", "lock_increased", "rebase_claim"]);

/** Quantity changes from the accounted lock histories; merged histories repeat an event. */
export function lockQuantityChanges(rows: GovernanceRow[], chainId: number): LockQuantityChange[] {
  const changes = new Map<string, LockQuantityChange>();
  for (const row of rows) {
    if (row.kind !== "lock") continue;
    // Each escrow locks the AERO of its own protocol version, priced on its own.
    const parts = row.lockPanel?.lockExposureId?.toLowerCase().split(":") ?? [];
    const version = lookupProtocolContract(chainId, parts.find((part) => part.startsWith("0x")) ?? null)?.protocolVersion;
    const tokenAddress = listProtocolContracts({ chainId, role: "aero_token" })
      .find((entry) => entry.protocolVersion === version)?.address.toLowerCase();
    if (!tokenAddress) continue;
    for (const item of row.lockPanel?.lifecycle ?? []) {
      const sign = ADDS.has(item.eventType) ? 1 : item.eventType === "lock_withdrawn" ? -1 : 0;
      const amount = Number(item.amountDelta);
      if (!sign || !item.amountDelta || !Number.isFinite(amount)) continue;
      // A successor repeats its predecessor's events: they happened with the legacy token.
      if (changes.has(item.eventId) && version !== "aerodrome") continue;
      changes.set(item.eventId, { eventId: item.eventId, occurredAt: new Date(item.occurredAt), amount: sign * amount, tokenAddress });
    }
  }
  return [...changes.values()];
}

/** The AERO of one protocol version: what is locked now, what changed it, and its prices. */
export type LockTokenSeries = {
  lockedNow: number;
  changes: LockQuantityChange[];
  priceByBucket: Map<string, number>;
};

/**
 * Adds the value of the locks to every point, so the series means what the net value
 * card means. The quantity at a past bucket is what is locked now minus what history
 * shows was locked after it, the same rule the idle balances follow. `missingPrice`
 * says a bucket held locked AERO that had no price.
 */
export function addLockValuesToPoints(input: {
  points: OverviewChartPoint[];
  bucketMs: number;
  series: LockTokenSeries[];
  /** The current point shows the live value the card shows. */
  current: { bucketTimestamp: string; valueUsd: number | null };
}) {
  let missingPrice = false;
  const points = input.points.map((point) => {
    const end = Date.parse(point.capturedAt) + input.bucketMs;
    const isCurrent = point.capturedAt === input.current.bucketTimestamp && input.current.valueUsd !== null;
    let lockValueUsd: number | null = isCurrent ? input.current.valueUsd : 0;
    for (const series of isCurrent ? [] : input.series) {
      const quantity = Math.max(series.changes
        .filter((change) => change.occurredAt.getTime() >= end)
        .reduce((sum, change) => sum - change.amount, series.lockedNow), 0);
      if (quantity === 0) continue;
      const price = series.priceByBucket.get(point.capturedAt);
      if (price === undefined) missingPrice = true;
      lockValueUsd = price === undefined || lockValueUsd === null ? null : lockValueUsd + quantity * price;
    }
    return point.totalValueUsd === null || lockValueUsd === null
      ? point
      : { ...point, totalValueUsd: point.totalValueUsd + lockValueUsd };
  });
  return { points, missingPrice };
}
