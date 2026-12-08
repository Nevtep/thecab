import { lookupProtocolContract } from "@/server/protocols/registry";
import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./chronological-accounting";
import { matchLockByEscrow, votingEscrowFromLockKey } from "./governance-lock-identity";
import {
  MIGRATION_SOURCE_HISTORY_MISSING_REASON, migratedFromEntityId, ownLinks, weakerConfidence, weakerCoverage,
} from "./migration-links";

export type EngineV2GovernanceProjection = {
  locks: EngineV2GovernanceLockProjection[];
  managedLinks: EngineV2ManagedLockProjection[];
  epochs: EngineV2GovernanceEpochProjection[];
  events: EngineV2GovernanceEventProjection[];
};

export type EngineV2GovernanceLockProjection = {
  lockKey: string;
  tokenId: string;
  votingEscrowAddress: string | null;
  originKind: string;
  status: string;
  managedTokenId: string | null;
  /** Lock this one continues, with evidence of the migration. */
  migratedFromLockKey?: string | null;
  coverageStatus: string;
  confidence: string;
  reasonCodes: string[];
};

export type EngineV2ManagedLockProjection = {
  userTokenId: string;
  managedTokenId: string;
  managerAddress: string | null;
  depositedAt: Date;
  txHash: string;
  sourceEventId: string | null;
  votingEscrowAddress: string | null;
};

export type EngineV2GovernanceEpochProjection = {
  epochId: string;
  lockTokenId: string | null;
  events: string[];
  epochStartAt: Date | null;
  epochEndAt: Date | null;
  coverageStatus: string;
  confidence: string;
  reasonCodes: string[];
};

export type EngineV2GovernanceEventProjection = {
  eventId: string | null;
  eventType: string;
  tokenId: string | null;
  votingEscrowAddress: string | null;
  txHash: string;
  occurredAt: Date;
  amountRaw: string | null;
  lockEnd: Date | null;
  coverageStatus: string;
  confidence: string;
  reasonCodes: string[];
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asDate(value: unknown) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function startOfObservedGovernanceWeek(value: Date) {
  const result = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  const day = result.getUTCDay();
  const daysSinceThursday = (day + 3) % 7;
  result.setUTCDate(result.getUTCDate() - daysSinceThursday);
  return result;
}

function addDays(value: Date, days: number) {
  const result = new Date(value);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function observedGovernanceEpochId(value: Date) {
  return `observed:${startOfObservedGovernanceWeek(value).toISOString().slice(0, 10)}`;
}

function governanceEpochContext(event: EngineV2DomainEventLike) {
  const metadata = asRecord(event.metadataJson);
  const explicitEpochId = asString(metadata.epochId);
  if (explicitEpochId) {
    return {
      epochId: explicitEpochId,
      epochStartAt: asDate(metadata.epochStartAt) ?? asDate(metadata.epochStart),
      epochEndAt: asDate(metadata.epochEndAt) ?? asDate(metadata.epochEnd),
      reasonCodes: [] as string[],
      coverageStatus: event.coverageStatus,
      confidence: event.confidence,
    };
  }

  const isEpochScopedEvent =
    event.eventType.includes("vote") ||
    event.eventType.includes("poke") ||
    event.eventType.includes("reset") ||
    event.eventType.includes("claim") ||
    event.eventType.includes("rebase");
  if (!isEpochScopedEvent) return null;

  const epochStartAt = startOfObservedGovernanceWeek(event.occurredAt);
  return {
    epochId: observedGovernanceEpochId(event.occurredAt),
    epochStartAt,
    epochEndAt: addDays(epochStartAt, 7),
    reasonCodes: ["derivedEpochFromEventTimestamp"],
    coverageStatus: event.coverageStatus === "full" ? "partial" : event.coverageStatus,
    confidence: event.confidence === "high" ? "medium" : event.confidence,
  };
}

function linkForEvent(links: EngineV2EntityLinkLike[], event: EngineV2DomainEventLike, entityType: string) {
  if (!event.id) return null;
  return links.find((link) => link.domainEventId === event.id && link.entityType === entityType) ?? null;
}

function isGovernanceEvent(event: EngineV2DomainEventLike) {
  return event.eventFamily === "governance" || event.eventType.startsWith("governance_") || event.eventType.includes("lock") || event.eventType.includes("vote");
}

/** A lock NFT arriving or leaving by transfer starts or ends that lock's history in this wallet. */
function transferredLock(event: EngineV2DomainEventLike) {
  const direction = event.eventType === "nft_received_by_transfer" ? "in" : event.eventType === "nft_sent_by_transfer" ? "out" : null;
  if (!direction) return null;
  const movements = asRecord(event.evidenceJson).movements;
  const received = (Array.isArray(movements) ? movements.map(asRecord) : []).find((movement) => (
    movement.direction === direction && lookupProtocolContract(event.chainId, asString(movement.tokenAddress))?.role === "voting_escrow"
  ));
  return received
    ? { votingEscrowAddress: asString(received.tokenAddress)!.toLowerCase(), lockTokenId: asString(received.tokenId) }
    : null;
}

export function accountGovernance(input: { events: EngineV2DomainEventLike[]; links?: EngineV2EntityLinkLike[] }): EngineV2GovernanceProjection {
  const allLinks = input.links ?? [];
  const links = ownLinks(allLinks);
  const locks = new Map<string, EngineV2GovernanceLockProjection>();
  const managedLinks: EngineV2ManagedLockProjection[] = [];
  const epochs = new Map<string, EngineV2GovernanceEpochProjection>();
  const events: EngineV2GovernanceEventProjection[] = [];
  // What each lock holds, as far as its own events say.
  const heldByLock = new Map<string, bigint>();

  // One transfer can move several lock NFTs: each one has its own history.
  const perLock = input.events.flatMap((event) => {
    if (!event.eventType.endsWith("_by_transfer")) return [event];
    const movements = asRecord(event.evidenceJson).movements;
    const locksMoved = (Array.isArray(movements) ? movements.map(asRecord) : [])
      .filter((movement) => lookupProtocolContract(event.chainId, asString(movement.tokenAddress))?.role === "voting_escrow");
    return locksMoved.length > 1
      ? locksMoved.map((movement) => ({ ...event, evidenceJson: { ...asRecord(event.evidenceJson), movements: [movement] } }))
      : [event];
  });

  for (const event of perLock) {
    const transferred = transferredLock(event);
    if (!transferred && !isGovernanceEvent(event)) continue;
    const metadata: Record<string, unknown> = { ...asRecord(event.metadataJson), ...transferred };
    const evidence = asRecord(event.evidenceJson);
    const lockLink = linkForEvent(links, event, "governance_lock");
    const tokenId = asString(metadata.lockTokenId) ?? asString(metadata.tokenId) ?? asString(evidence.lockTokenId);
    const votingEscrowAddress = asString(metadata.votingEscrowAddress) ?? asString(evidence.votingEscrowAddress)
      ?? votingEscrowFromLockKey(lockLink?.entityId);
    const lockKey = lockLink?.entityId ?? (votingEscrowAddress && tokenId ? `${event.chainId}:${votingEscrowAddress.toLowerCase()}:${tokenId}` : null);
    const managedTokenId = asString(metadata.managedTokenId);

    if (lockKey && tokenId) {
      const current = locks.get(lockKey) ?? {
        lockKey,
        tokenId,
        votingEscrowAddress,
        originKind: "unknown",
        status: "unknown",
        managedTokenId: null,
        migratedFromLockKey: null,
        coverageStatus: event.coverageStatus,
        confidence: event.confidence,
        reasonCodes: [],
      } satisfies EngineV2GovernanceLockProjection;
      if (event.eventType.includes("create")) current.originKind = "create_lock";
      if (event.eventType.includes("grant") || event.eventType.includes("transfer_in")) current.originKind = "protocol_grant_or_external_transfer";
      if (event.eventType.includes("depositManaged") || event.eventType.includes("deposit_managed")) current.status = "deposited_managed";
      if (managedTokenId) current.managedTokenId = managedTokenId;
      if (event.eventType === "governance_managed_exit") {
        current.status = "unknown";
        current.managedTokenId = null;
      }
      current.reasonCodes = [...new Set([...current.reasonCodes, ...event.reasonCodes])];
      if (event.eventType === "lock_migrated") {
        const fromKey = migratedFromEntityId(allLinks, event, "governance_lock");
        const source = fromKey ? locks.get(fromKey) ?? null : null;
        current.coverageStatus = weakerCoverage(current.coverageStatus, event.coverageStatus);
        current.confidence = weakerConfidence(current.confidence, event.confidence);
        if (!fromKey && metadata.migrationSide === "source") current.status = "withdrawn";
        if (fromKey) current.migratedFromLockKey = fromKey;
        if (source) {
          source.status = "withdrawn";
          current.coverageStatus = weakerCoverage(current.coverageStatus, source.coverageStatus);
          current.confidence = weakerConfidence(current.confidence, source.confidence);
          current.originKind = source.originKind;
          current.reasonCodes = [...new Set([...source.reasonCodes, ...current.reasonCodes])];
        } else if (fromKey) {
          if (current.coverageStatus === "full") current.coverageStatus = "partial";
          current.reasonCodes = [...new Set([...current.reasonCodes, MIGRATION_SOURCE_HISTORY_MISSING_REASON])];
        }
      }
      locks.set(lockKey, current);
    }

    if (event.eventType === "governance_lock_merge" && votingEscrowAddress) {
      const merged = locks.get(`${event.chainId}:${votingEscrowAddress.toLowerCase()}:${asString(metadata.mergedLockTokenId)}`);
      if (merged) merged.status = "withdrawn";
    }

    if (tokenId && managedTokenId && (event.eventType.includes("depositManaged") || event.eventType.includes("deposit_managed"))) {
      managedLinks.push({
        userTokenId: tokenId,
        managedTokenId,
        managerAddress: asString(metadata.managerAddress),
        depositedAt: event.occurredAt,
        txHash: event.txHash,
        sourceEventId: event.id ?? null,
        votingEscrowAddress,
      });
    }

    const epochContext = governanceEpochContext(event);
    if (epochContext) {
      const current = epochs.get(epochContext.epochId) ?? {
        epochId: epochContext.epochId,
        lockTokenId: tokenId,
        events: [],
        epochStartAt: epochContext.epochStartAt,
        epochEndAt: epochContext.epochEndAt,
        coverageStatus: epochContext.coverageStatus,
        confidence: epochContext.confidence,
        reasonCodes: [],
      };
      current.epochStartAt = current.epochStartAt ?? epochContext.epochStartAt;
      current.epochEndAt = current.epochEndAt ?? epochContext.epochEndAt;
      current.reasonCodes = [...new Set([...current.reasonCodes, ...epochContext.reasonCodes])];
      current.events.push(event.id ?? event.txHash);
      epochs.set(epochContext.epochId, current);
    }

    let amountRaw = asString(metadata.lockAmountRaw) ?? asString(metadata.mergedAmountRaw)
      ?? asString(metadata.amountRaw) ?? asString(evidence.amountRaw);
    if (lockKey) {
      const held = heldByLock.get(lockKey);
      const total = asString(metadata.lockTotalAmountRaw) ?? (event.eventType === "lock_migrated" ? amountRaw : null)
        ?? (event.eventType === "governance_lock_created" ? amountRaw : null);
      if (total) heldByLock.set(lockKey, BigInt(total));
      else if (held !== undefined && amountRaw && /increase|rebase/.test(event.eventType)) heldByLock.set(lockKey, held + BigInt(amountRaw));
      if (event.eventType === "nft_sent_by_transfer") {
        amountRaw = held === undefined ? null : held.toString();
        heldByLock.delete(lockKey);
        const sent = locks.get(lockKey);
        if (sent) sent.status = "withdrawn";
      }
    }

    events.push({
      eventId: event.id ?? null,
      eventType: event.eventType,
      tokenId,
      votingEscrowAddress,
      txHash: event.txHash,
      occurredAt: event.occurredAt,
      amountRaw,
      lockEnd: asDate(metadata.lockEnd) ?? asDate(evidence.lockEnd),
      coverageStatus: event.coverageStatus,
      confidence: event.confidence,
      reasonCodes: event.reasonCodes,
    });
  }

  // An event without escrow is not assigned to either lock when two share its token id.
  for (const event of events) {
    if (!event.tokenId || event.votingEscrowAddress) continue;
    const candidates = [...locks.values()].filter((lock) => lock.tokenId === event.tokenId);
    const { reasonCode } = matchLockByEscrow(candidates, null);
    if (!reasonCode) continue;
    event.coverageStatus = "unresolved";
    event.reasonCodes = [...new Set([...event.reasonCodes, reasonCode])];
  }

  return {
    locks: [...locks.values()],
    managedLinks,
    epochs: [...epochs.values()],
    events,
  };
}
