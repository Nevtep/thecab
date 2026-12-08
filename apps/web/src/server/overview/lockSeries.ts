import { listProtocolContracts, lookupProtocolContract } from "@/server/protocols/registry";

import type { OverviewChartPoint } from "./overview.types";

/** A change of the locked AERO quantity that the analysis evidenced: positive locks more. */
export type LockQuantityChange = { eventId: string; occurredAt: Date; amount: number; tokenAddress: string };

type GovernanceRow = {
  kind?: string;
  lockPanel?: { lockExposureId?: string | null; lifecycle?: Array<{ eventId: string; eventType: string; occurredAt: string; amountDelta: string | null }> };
};

const ADDS = new Set(["lock_created", "lock_increased", "rebase_claim"]);
/** Events from which a lock history can say the wallet holds it. */
const STARTS = ["lock_migrated", "lock_created", "lock_received"];

function aeroToken(chainId: number, version: string) {
  return listProtocolContracts({ chainId, role: "aero_token" })
    .find((entry) => entry.protocolVersion === version)?.address.toLowerCase();
}

/** The AERO a lock holds: each escrow locks the token of its own protocol version. */
export function lockTokenAddress(chainId: number, lockExposureId: string | null | undefined) {
  const parts = lockExposureId?.toLowerCase().split(":") ?? [];
  const version = lookupProtocolContract(chainId, parts.find((part) => part.startsWith("0x")) ?? null)?.protocolVersion;
  return version ? aeroToken(chainId, version) : undefined;
}

/**
 * Quantity changes from the accounted lock histories (merged histories repeat an
 * event), and since when each token was locked. A token has a start only when every
 * history of its locks says when it began.
 */
export function lockQuantityHistory(rows: GovernanceRow[], chainId: number) {
  const changes = new Map<string, LockQuantityChange>();
  const starts = new Map<string, Array<Date | null>>();
  for (const row of rows) {
    if (row.kind !== "lock") continue;
    // Each escrow locks the AERO of its own protocol version, priced on its own.
    const parts = row.lockPanel?.lockExposureId?.toLowerCase().split(":") ?? [];
    const version = lookupProtocolContract(chainId, parts.find((part) => part.startsWith("0x")) ?? null)?.protocolVersion;
    const tokenAddress = version ? aeroToken(chainId, version) : undefined;
    if (!tokenAddress) continue;
    const lifecycle = row.lockPanel?.lifecycle ?? [];
    const migrated = lifecycle.find((item) => item.eventType === "lock_migrated");
    // A successor repeats its predecessor's events; its own history starts at the migration.
    const isSuccessor = Boolean(migrated) && version === "aero";
    const startOf = (items: typeof lifecycle) => STARTS.slice(1).map((type) => items.find((item) => item.eventType === type)).find(Boolean);
    const start = isSuccessor ? migrated : startOf(lifecycle);
    starts.set(tokenAddress, [...starts.get(tokenAddress) ?? [], start ? new Date(start.occurredAt) : null]);
    // What a successor repeats from before the migration happened to the old token.
    const inherited = new Set(isSuccessor ? lifecycle.slice(0, lifecycle.indexOf(migrated!)) : []);
    const legacy = aeroToken(chainId, "aerodrome");
    const legacyStart = startOf([...inherited]);
    if (legacy && legacyStart) starts.set(legacy, [...starts.get(legacy) ?? [], new Date(legacyStart.occurredAt)]);

    for (const item of lifecycle) {
      const amount = Number(item.amountDelta);
      if (!item.amountDelta || !Number.isFinite(amount)) continue;
      const occurredAt = new Date(item.occurredAt);
      if (item.eventType === "lock_migrated") {
        // The quantity leaves the legacy token and arrives in the new one.
        for (const [side, sign] of [["aerodrome", -1], ["aero", 1]] as const) {
          const address = aeroToken(chainId, side);
          if (address) changes.set(`${item.eventId}:${side}`, { eventId: item.eventId, occurredAt, amount: sign * amount, tokenAddress: address });
        }
        continue;
      }
      const sign = ADDS.has(item.eventType) ? 1 : item.eventType === "lock_withdrawn" || item.eventType === "lock_sent" ? -1 : 0;
      if (!sign) continue;
      // A successor repeats its predecessor's events: they happened with the legacy token.
      const changed = inherited.has(item) && legacy ? legacy : tokenAddress;
      if (changes.has(item.eventId) && version !== "aerodrome") continue;
      changes.set(item.eventId, { eventId: item.eventId, occurredAt, amount: sign * amount, tokenAddress: changed });
    }
  }
  const heldFrom = new Map([...starts].flatMap(([address, dates]) => (
    dates.every((date) => date !== null)
      ? [[address, new Date(Math.min(...dates.map((date) => date!.getTime())))] as const]
      : []
  )));
  return { changes: [...changes.values()], heldFrom };
}

export function lockQuantityChanges(rows: GovernanceRow[], chainId: number): LockQuantityChange[] {
  return lockQuantityHistory(rows, chainId).changes;
}

/** The AERO of one protocol version: what is locked now, what changed it, and its prices. */
export type LockTokenSeries = {
  lockedNow: number;
  changes: LockQuantityChange[];
  priceByBucket: Map<string, number>;
  /** Nothing of this token was locked before this. */
  heldFrom?: Date | null;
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
      if (series.heldFrom && series.heldFrom.getTime() >= end) continue;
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
