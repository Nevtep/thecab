import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { formatUnits } from "viem";

import type { GovernanceLockPanel, GovernanceResponse, GovernanceValueState } from "@/server/governance/governance.types";
import { listProtocolContracts } from "@/server/protocols/registry";

import type { LiveLock } from "./locks";
import { LIVE_VALUE_OVERLAY_REASON, LIVE_VALUE_STALE_REASON, LIVE_VALUE_UNAVAILABLE_REASON } from "./overlay";
import type { LiveSnapshot, LiveSnapshotResult } from "./snapshot";

/** AERO and the voting power it grants both use 18 decimals. */
const AERO_DECIMALS = 18;

const LOCK_FAILURE = /^(lock_enumeration|relay_enumeration|lock_read)/;

function lockPrice(snapshot: LiveSnapshot, lock: LiveLock) {
  // Each protocol version locks its own AERO, priced on its own.
  const aero = listProtocolContracts({ chainId: snapshot.chainId, role: "aero_token" })
    .find((entry) => entry.protocolVersion === lock.protocolVersion)?.address.toLowerCase();
  return aero ? snapshot.tokenInfo?.[aero]?.price?.usd ?? null : null;
}

const total = (values: Array<bigint | null>) => values.some((value) => value === null)
  ? null
  : formatUnits(values.reduce<bigint>((sum, value) => sum + value!, 0n), AERO_DECIMALS);

const expiryOf = (lock: LiveLock) => lock.isPermanent || !lock.endTimestamp || lock.endTimestamp === "0"
  ? null
  : new Date(Number(lock.endTimestamp) * 1000).toISOString();

/**
 * Locked amount, voting power and expiry are current state, read from the chain. The
 * history of each lock stays as the analysis accounted it. A lock list that cannot be
 * read completely leaves the persisted figures, flagged.
 */
export function applyLiveGovernance(response: GovernanceResponse, result: LiveSnapshotResult | null): GovernanceResponse {
  if (response.screenKind === "locked") return response;
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  // A managed escrow NFT is not a lock the wallet owns.
  const locks = snapshot?.locks.filter((lock) => lock.state !== "managed") ?? [];
  const amount = total(locks.map((lock) => lock.lockedAmountRaw === null ? null : BigInt(lock.lockedAmountRaw)));
  if (!snapshot || amount === null || snapshot.reasonCodes.some((code) => LOCK_FAILURE.test(code))) {
    const flagged = <T extends { reasonCodes: string[] }>(state: T) => ({
      ...state, coverageState: "partial" as const, reasonCodes: [...new Set([...state.reasonCodes, LIVE_VALUE_UNAVAILABLE_REASON])],
    });
    return { ...response, summary: { ...response.summary, lockedAero: flagged(response.summary.lockedAero), veAeroExposure: flagged(response.summary.veAeroExposure) } };
  }

  const stale = result!.status === "stale";
  const reason = stale ? LIVE_VALUE_STALE_REASON : LIVE_VALUE_OVERLAY_REASON;
  const state = (value: string | null, valueUsd?: string | null): GovernanceValueState => ({
    value, valueUsd, coverageState: stale || value === null || valueUsd === null ? "partial" : "full", confidence: "high", reasonCodes: [reason], asOf: snapshot.capturedAt,
  });
  const amountOf = (lock: LiveLock) => formatUnits(BigInt(lock.lockedAmountRaw!), AERO_DECIMALS);
  const usdOf = (lock: LiveLock) => {
    const price = lockPrice(snapshot, lock);
    return price === null ? null : Number(amountOf(lock)) * price;
  };
  const values = locks.map(usdOf);
  const valueUsd = values.some((value) => value === null) ? null : String(sumUsd(values.map((value) => value!)));
  const power = total(locks.map((lock) => lock.votingPowerRaw === null ? null : BigInt(lock.votingPowerRaw)));
  const expiresAt = locks.map(expiryOf).filter((value): value is string => value !== null).sort()[0] ?? null;

  // Token ids repeat across escrows, so the escrow is part of the identity.
  const sameEscrow = (row: GovernanceLockPanel, lock: LiveLock) => `:${(row.lockExposureId ?? "").toLowerCase()}`
    .includes(`:${lock.chainId}:${lock.votingEscrow.toLowerCase()}:`);
  const ownRow = (lock: LiveLock) => response.locks.rows
    .find((row) => (row.lockId === lock.tokenId || row.managedTokenId === lock.tokenId) && sameEscrow(row, lock));
  const owned = new Set(locks.map(ownRow));
  // A Relay stake has the Relay's id: its history is that of the locks deposited into the Relay.
  const joinedRows = (lock: LiveLock) => !lock.relay ? [] : response.locks.rows.filter((row) => !owned.has(row)
    && sameEscrow(row, lock) && row.relayAddresses?.includes(lock.relay!.address.toLowerCase()));
  const absorbed = new Set<GovernanceLockPanel>();

  const panels: GovernanceLockPanel[] = locks.map((lock) => {
    const own = ownRow(lock);
    const joined = joinedRows(lock);
    joined.forEach((row) => absorbed.add(row));
    const histories = [...(own ? [own] : []), ...joined];
    const persisted = histories[0];
    const lifecycle = [...new Map(histories.flatMap((row) => row.lifecycle ?? []).map((item) => [item.eventId, item])).values()]
      .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
    const createdAt = histories.map((row) => row.createdAt).filter((value): value is string => Boolean(value)).sort()[0] ?? null;
    const usd = usdOf(lock);
    return {
      lockExposureId: persisted?.lockExposureId ?? `${lock.chainId}:${lock.votingEscrow.toLowerCase()}:${lock.tokenId}`,
      lockId: lock.tokenId,
      lockKind: lock.relay ? "managed_or_relay" : "direct",
      status: lock.expired ? "expired" : "active",
      createdAt,
      expiresAt: expiryOf(lock),
      managedTokenId: persisted?.managedTokenId ?? null,
      delegated: Boolean(lock.relay),
      // Aero only: the raw `delegates(tokenId)` read live; null when unreadable.
      ...(lock.delegateTokenId !== undefined ? { delegateTokenId: lock.delegateTokenId } : {}),
      permanent: lock.isPermanent === true,
      lockedAeroAmount: amountOf(lock),
      lockedAeroValueUsd: usd === null ? null : String(usd),
      veAeroExposure: lock.votingPowerRaw === null ? null : formatUnits(BigInt(lock.votingPowerRaw), AERO_DECIMALS),
      coverageState: stale || usd === null || lock.votingPowerRaw === null ? "partial" : "full",
      confidence: "high",
      reasonCodes: [...new Set([reason, ...lock.reasonCodes])],
      lifecycle,
    };
  });

  return {
    ...response,
    screenKind: panels.length > 0 ? "ready" : response.screenKind,
    summary: {
      ...response.summary,
      lockedAero: state(amount, valueUsd),
      veAeroExposure: { ...state(power), delegated: locks.length > 0 && locks.every((lock) => lock.relay) },
      lockExpiry: { permanent: locks.length > 0 && locks.every((lock) => lock.isPermanent === true), expiresAt, remainingDays: expiresAt ? Math.ceil((Date.parse(expiresAt) - Date.now()) / 86_400_000) : null, coverageState: stale ? "partial" : "full", confidence: "high", reasonCodes: [reason] },
    },
    locks: {
      // The current locks are the ones read live. Past locks, and histories the chain
      // names under another id (a stake inside a Relay), stay listed without current figures.
      rows: [...panels, ...response.locks.rows.flatMap((row) => {
        if (absorbed.has(row) || panels.some((panel) => panel.lockExposureId === row.lockExposureId)) return [];
        if (row.status === "withdrawn") return [row];
        return row.lifecycle?.some((item) => item.eventType === "relay_joined")
          ? [{ ...row, lockedAeroAmount: null, lockedAeroValueUsd: null, veAeroExposure: null }]
          : [];
      })],
      primaryLockId: panels[0]?.lockExposureId ?? null,
      primaryLock: panels[0] ?? null,
    },
  };
}

const WEEK_MS = 7 * 86_400_000;

/** Start of the protocol week (Thursday 00:00 UTC) that contains `at`, as the stored epochs count them. */
function epochStart(at: Date) {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 3) % 7));
  return day;
}

/** `part` of `whole` as a percent with four decimals, truncated like the stored ballots. */
function percentOf(part: bigint, whole: bigint) {
  if (whole === 0n) return null;
  const scaled = (part * 1_000_000n) / whole;
  const fraction = (scaled % 10_000n).toString().padStart(4, "0").replace(/0+$/, "");
  return fraction ? `${scaled / 10_000n}.${fraction}` : `${scaled / 10_000n}`;
}

type Ballot = { version: string; relay: boolean; complete: boolean; items: Array<{ pool: string | null; weight: bigint }> };

/** What one lock votes now, by pool; a gauge the registry does not name keeps its weight without a pool. */
function ballotOf(lock: LiveLock, gaugePools: ReadonlyMap<string, string>): Ballot | null {
  const votes = lock.votes;
  if (!votes) return null;
  if (votes.kind === "epoch_pools") {
    return { version: lock.protocolVersion, relay: Boolean(lock.relay), complete: true, items: votes.pools.map((item) => ({ pool: item.pool.toLowerCase(), weight: BigInt(item.weightRaw) })) };
  }
  if (!votes.gauges) return null;
  const items = votes.gauges.map((item) => ({ pool: gaugePools.get(item.gauge.toLowerCase())?.toLowerCase() ?? null, weight: BigInt(item.weightRaw) }));
  return { version: lock.protocolVersion, relay: Boolean(lock.relay), complete: items.every((item) => item.pool !== null), items };
}

/**
 * The pools each lock votes in the current epoch are current state: they are read live, per
 * gauge for Aero, and a gauge is named by the pool the LeafVoter `FactoryRegistry` registered
 * it for (the stored Aero catalog). Past epochs keep what the analysis recorded. With a lock
 * selected, only that lock's votes count. Votes that cannot be read change nothing.
 */
export function applyLiveEpochVotes(
  response: GovernanceResponse,
  result: LiveSnapshotResult | null,
  input: { gaugePools: ReadonlyMap<string, string>; lock?: string | null },
): GovernanceResponse {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  if (response.screenKind === "locked" || !snapshot?.capturedAt) return response;
  // Locks or Relays left out of the read would drop their pools from the week's ballot.
  if (snapshot.reasonCodes.some((code) => LOCK_FAILURE.test(code))) return response;
  const panelOf = (lock: LiveLock) => response.locks.rows.find((row) => row.lockId === lock.tokenId
    && `:${(row.lockExposureId ?? "").toLowerCase()}`.includes(`:${lock.chainId}:${lock.votingEscrow.toLowerCase()}:`));
  const ballots = snapshot.locks
    .filter((lock) => lock.state !== "managed" && (!input.lock || panelOf(lock)?.lockExposureId === input.lock))
    .map((lock) => ballotOf(lock, input.gaugePools));
  // One unreadable ballot leaves the epoch's votes unknown.
  if (ballots.length === 0 || ballots.some((ballot) => ballot === null)) return response;
  const voting = (ballots as Ballot[]).filter((ballot) => ballot.items.some((item) => item.weight > 0n));

  // Weights of different escrows are different units: they are only added within one. A Relay
  // ballot is the whole pooled stake, not the wallet's share, so it is never added to another.
  const comparable = voting.every((ballot) => ballot.version === voting[0]!.version)
    && (voting.length === 1 || voting.every((ballot) => !ballot.relay));
  const total = voting.flatMap((ballot) => ballot.items).reduce((sum, item) => sum + item.weight, 0n);
  const byPool = new Map<string, bigint>();
  for (const item of voting.flatMap((ballot) => ballot.items)) {
    if (item.pool && item.weight > 0n) byPool.set(item.pool, (byPool.get(item.pool) ?? 0n) + item.weight);
  }
  const knownLabels = new Map(response.epochTimeline.epochs.flatMap((epoch) => epoch.votedPools.map((pool) => [pool.poolId, pool.label] as const)));
  const votedPools = [...byPool].map(([pool, weight]) => {
    const poolId = `${snapshot.chainId}:${pool}`;
    return { poolId, label: knownLabels.get(poolId) ?? `Pool-${pool.slice(0, 4)}...${pool.slice(-4)}`, weightPercent: comparable ? percentOf(weight, total) : null };
  });
  const relays = voting.filter((ballot) => ballot.relay).length;
  const voteMode = relays === voting.length ? "relay" as const : relays === 0 ? "manual" as const : "mixed" as const;
  const covered = result!.status !== "stale" && voting.every((ballot) => ballot.complete);

  const start = epochStart(new Date(snapshot.capturedAt));
  const date = start.toISOString().slice(0, 10);
  const epochId = `observed:${date}`;
  const stored = response.epochTimeline.epochs.find((epoch) => epoch.epochId === epochId);
  // Every ballot was read and none votes: the week's earlier ballot no longer stands.
  if (voting.length === 0) {
    return stored
      ? { ...response, epochTimeline: { ...response.epochTimeline, epochs: response.epochTimeline.epochs.map((epoch) => (epoch === stored ? {
        ...epoch,
        votedPools: [],
        liveBallot: { asOf: snapshot.capturedAt, storedCard: true },
        // An empty ballot from a last-good read is not this week's verified state.
        coverageState: result!.status === "stale" ? "partial" as const : epoch.coverageState,
      } : epoch)) } }
      : response;
  }
  const current = {
    ...(stored ?? {
      epochId,
      epochLabel: `Observed week ${date}`,
      epochStartAt: start.toISOString(),
      epochEndAt: new Date(start.getTime() + WEEK_MS).toISOString(),
      resetState: "unknown" as const,
      rewardState: "unknown" as const,
      feesUsd: null,
      bribesUsd: null,
      rebasesUsd: null,
      confidence: "high" as const,
    }),
    votedPools,
    voteMode,
    liveBallot: { asOf: snapshot.capturedAt, storedCard: Boolean(stored) },
    // A week the analysis has not covered yet is only as complete as its votes: its rewards are not booked.
    coverageState: covered && stored?.coverageState === "full" ? "full" as const : "partial" as const,
  };
  const epochs = stored
    ? response.epochTimeline.epochs.map((epoch) => (epoch === stored ? current : epoch))
    : [...response.epochTimeline.epochs, current];
  return { ...response, epochTimeline: { ...response.epochTimeline, epochs } };
}
