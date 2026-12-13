/**
 * A governance lock is identified by `chainId:votingEscrow:tokenId`. Token ids
 * collide across escrows (legacy veNFT #N and sAERO #N are different locks), so
 * a token id alone only identifies a lock when a single escrow can match.
 */

import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./chronological-accounting";

export const AMBIGUOUS_LOCK_ESCROW_REASON = "ambiguous_voting_escrow_token_id";

const LOCK_KEY_PATTERN = /^\d+:(0x[a-f0-9]{40}):\d+$/i;

export function votingEscrowFromLockKey(lockKey: string | null | undefined) {
  return lockKey?.match(LOCK_KEY_PATTERN)?.[1]?.toLowerCase() ?? null;
}

/**
 * Picks the lock among those sharing a token id. A known escrow must match
 * exactly; an unknown one resolves only when there is a single candidate.
 */
export function matchLockByEscrow<T extends { votingEscrowAddress: string | null }>(
  candidates: readonly T[],
  votingEscrowAddress: string | null | undefined,
) {
  const escrow = votingEscrowAddress?.toLowerCase();
  if (escrow) {
    return { lock: candidates.find((item) => item.votingEscrowAddress?.toLowerCase() === escrow) ?? null, reasonCode: null };
  }
  if (candidates.length > 1) return { lock: null, reasonCode: AMBIGUOUS_LOCK_ESCROW_REASON };
  return { lock: candidates[0] ?? null, reasonCode: null };
}

const text = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/**
 * The lock an event acts on: its `governance_lock` link, else its escrow and token id.
 * `metadata` defaults to the event's own; callers may pass it enriched.
 */
export function governanceLockIdentity(
  links: readonly EngineV2EntityLinkLike[],
  event: EngineV2DomainEventLike,
  metadata: Record<string, unknown> = record(event.metadataJson),
) {
  const evidence = record(event.evidenceJson);
  const lockLink = event.id
    ? links.find((link) => link.domainEventId === event.id && link.entityType === "governance_lock") ?? null
    : null;
  const tokenId = text(metadata.lockTokenId) ?? text(metadata.tokenId) ?? text(evidence.lockTokenId);
  const votingEscrowAddress = text(metadata.votingEscrowAddress) ?? text(evidence.votingEscrowAddress)
    ?? votingEscrowFromLockKey(lockLink?.entityId);
  const lockKey = lockLink?.entityId ?? (votingEscrowAddress && tokenId ? `${event.chainId}:${votingEscrowAddress.toLowerCase()}:${tokenId}` : null);
  return { lockKey, tokenId, votingEscrowAddress };
}
