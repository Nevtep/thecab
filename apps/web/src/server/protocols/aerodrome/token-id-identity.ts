import {
  AMBIGUOUS_TOKEN_ID_REASON,
  UNKNOWN_DEPOSIT_FOR_MANAGER_REASON,
  knownPositionManager,
} from "@/server/analysis/engine-v2/accounting/deposit-identity";

/** Distinct registered position managers among the addresses recorded for one `chainId:tokenId`. */
export function knownPositionManagers(chainId: number, addresses: unknown[]) {
  return [...new Set(
    addresses
      .map((address) => knownPositionManager(chainId, address))
      .filter((address): address is string => Boolean(address)),
  )];
}

/**
 * Picks the owner among deposits that already share the requested tokenId,
 * following the engine-v2 rule: without a known source manager only a single
 * match is safe; with one, a deposit of another manager never matches.
 */
export function matchDepositByTokenId<T>(input: {
  chainId: number | null | undefined;
  matches: T[];
  managerAddressOf: (match: T) => unknown;
  positionManagerAddress?: unknown;
}): { match: T | null; reasonCode: string | null } {
  const { chainId, matches } = input;
  if (matches.length === 0) return { match: null, reasonCode: null };

  const managerOf = (value: unknown) => (typeof chainId === "number" ? knownPositionManager(chainId, value) : null);
  const positionManager = managerOf(input.positionManagerAddress);
  if (!positionManager) {
    return matches.length === 1
      ? { match: matches[0]!, reasonCode: null }
      : { match: null, reasonCode: AMBIGUOUS_TOKEN_ID_REASON };
  }

  const owned = matches.find((match) => managerOf(input.managerAddressOf(match)) === positionManager)
    ?? (matches.length === 1 && !managerOf(input.managerAddressOf(matches[0]!)) ? matches[0] : undefined);
  return owned !== undefined
    ? { match: owned, reasonCode: null }
    : { match: null, reasonCode: UNKNOWN_DEPOSIT_FOR_MANAGER_REASON };
}
