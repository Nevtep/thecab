/**
 * A governance lock is identified by `chainId:votingEscrow:tokenId`. Token ids
 * collide across escrows (legacy veNFT #N and sAERO #N are different locks), so
 * a token id alone only identifies a lock when a single escrow can match.
 */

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
