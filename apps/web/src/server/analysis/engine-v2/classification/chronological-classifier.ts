import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
import { isCoreChainToken } from "@/chains/chains";
import { resolveKnownProtocolAssetMatch } from "@/server/asset-trust/knownProtocolAssets";
import { NO_AERO_BASIC_FACTS, type AeroBasicFacts } from "@/server/protocols/aero/basicPools";
import { lookupProtocolContract, resolveTransactionProtocolVersions, type ProtocolVersion } from "@/server/protocols/registry";
import { dedupeDecodedTransactions, sortDecodedTransactionsChronologically } from "@/server/analysis/engine-v2/collection";

import { aeroBasicCandidates, lookupAeroContract } from "./aero-basic-contracts";
import { classifyAeroTransaction } from "./aero-classifier";
import { classifyAeroDirectTransaction } from "./aero-direct-classifier";
import { toEventMovement } from "./aero-draft";
import { buildPositionLedger } from "./position-ledger";
import { classifyBaseTransaction, type EngineV2Classification } from "./base-classifiers";
import { classifyGovernanceTransaction } from "./governance-classifier";
import { classifyManualDepositTransaction } from "./manual-deposit-classifier";
import { classifyStrategyTransaction } from "./strategy-classifier";

export type EngineV2ClassifiedTransaction = {
  tx: MoralisDecodedTransaction;
  sequenceIndex: number;
  /** The transaction's first event. */
  classification: EngineV2Classification;
  /** Further events of the same transaction, in execution order. */
  additionalClassifications?: EngineV2Classification[];
};

const KNOWN_PROTOCOL_ROLES = new Set(["aero_token", "voting_escrow", "position_manager"]);
const KNOWN_ASSET_KINDS = new Set(["token", "pool", "position-manager", "strategy-wrapper", "governance-lock"]);

/**
 * An asset is known when a chain-scoped source says what it is (spec 004
 * FR-020..FR-023, no large static allowlist): the core-token bootstrap of the
 * chain, the asset-trust known-protocol match, the Aero protocol registry, or
 * a token, pool, position or lock contract of the ABI registry. Unknown assets
 * are not judged as spam here: without provider trust signals their trust is
 * not evaluated (spec 004 FR-016, FR-019, FR-070).
 */
function isKnownAsset(input: {
  tokenAddress: string | null;
  chainId: number;
  registry: Map<Address, AbiRegistryEntry>;
}) {
  const token = input.tokenAddress?.toLowerCase();
  if (!token) return false;
  if (isCoreChainToken(input.chainId, token)) return true;
  if (resolveKnownProtocolAssetMatch(input.chainId, token)) return true;
  const protocolContract = lookupProtocolContract(input.chainId, token);
  if (protocolContract && KNOWN_PROTOCOL_ROLES.has(protocolContract.role)) return true;
  const entry = input.registry.get(token as Address);
  return Boolean(entry && entry.chainId === input.chainId && KNOWN_ASSET_KINDS.has(entry.expectedKind));
}

export function isThirdPartyTransaction(tx: MoralisDecodedTransaction, walletAddress: Address) {
  const wallet = walletAddress.toLowerCase();
  return tx.from_address?.toLowerCase() !== wallet && tx.to_address?.toLowerCase() !== wallet;
}

const unattributed = (reason: string): EngineV2Classification => ({
  eventType: "third_party_transaction_unattributed",
  eventFamily: "activity",
  coverageStatus: "unresolved",
  confidence: "none",
  reasonCodes: ["third_party_transaction", reason],
  evidence: { sourceClassifier: "third-party-guard" },
});

/**
 * A transaction neither sent by nor sent to the wallet reaches history because
 * one of its transfers (internal ETH, ERC-20 or ERC-721) names the wallet. Its
 * calls belong to someone else, so protocol activity is never inferred from it
 * and only the wallet's own movements are attributed. A movement only has an
 * economic effect when it moves a non-zero amount of a known asset: an unknown
 * contract can emit any `Transfer` it wants (address poisoning fakes transfers
 * "from" the wallet), and a zero-amount transfer moves nothing.
 * - No movement naming the wallet: unresolved (no wallet-scoped evidence).
 * - Only zero-amount movements: no economic effect, excluded.
 * - Only unknown assets: unrecognized asset, excluded and visible (out of scope
 *   for Aero accounting; trust not evaluated, never claimed as spam).
 * - Only known fungible assets in: capital in (cash-in).
 * - Only known fungible assets out: capital out (product spec: a transfer out
 *   of the wallet is a cash out).
 * - Only known protocol NFTs in (positions, locks): received by transfer; the
 *   NFT's origin needs identity backfill, so it is not capital in.
 * - Anything else (in and out together, known and unknown mixed, NFTs out):
 *   unresolved, because the transaction gives no wallet-scoped evidence.
 */
export function classifyThirdPartyTransaction(input: {
  tx: MoralisDecodedTransaction;
  walletAddress: Address;
  chainId: number;
  registry: Map<Address, AbiRegistryEntry>;
}): EngineV2Classification {
  const wallet = input.walletAddress.toLowerCase();
  const namedMovements = extractCanonicalMovements({ walletAddress: wallet, transaction: input.tx })
    .filter((movement) => (movement.direction === "in" || movement.direction === "out")
      && movement.movementKind !== "failed_internal_transfer");
  if (namedMovements.length === 0) return unattributed("no_wallet_scoped_evidence");

  const effective = namedMovements.filter((movement) => !isZeroAmount(movement.amountRaw));
  if (effective.length === 0) {
    return {
      eventType: "zero_value_external_noop",
      eventFamily: "activity",
      coverageStatus: "excluded",
      confidence: "high",
      reasonCodes: ["third_party_transaction", "no_economic_effect"],
      evidence: { sourceClassifier: "third-party-guard" },
    };
  }

  const isKnown = (movement: (typeof effective)[number]) => movement.assetType === "native"
    || isKnownAsset({ tokenAddress: movement.tokenAddress ?? null, chainId: input.chainId, registry: input.registry });
  const known = effective.filter(isKnown);
  if (known.length === 0) {
    return {
      eventType: "excluded_unrecognized_asset_transfer",
      eventFamily: "activity",
      coverageStatus: "excluded",
      confidence: "high",
      reasonCodes: ["third_party_transaction", "unrecognized_asset"],
      evidence: {
        sourceClassifier: "third-party-guard",
        tokenAddresses: [...new Set(effective.map((movement) => movement.tokenAddress ?? null))],
      },
    };
  }
  if (known.length !== effective.length) return unattributed("mixed_known_and_unknown_assets");

  const directions = new Set(known.map((movement) => movement.direction));
  if (directions.size > 1) return unattributed("mixed_wallet_flows");
  const direction = known[0].direction;
  const nfts = known.filter((movement) => movement.assetType === "erc721");

  if (nfts.length > 0) {
    if (nfts.length !== known.length || direction !== "in") return unattributed("protocol_nft_movement");
    return {
      eventType: "nft_received_by_transfer",
      eventFamily: "activity",
      coverageStatus: "partial",
      confidence: "medium",
      reasonCodes: ["third_party_transaction", "nft_origin_requires_identity_backfill"],
      evidence: {
        sourceClassifier: "third-party-guard",
        nfts: nfts.map((movement) => ({ contract: movement.tokenAddress ?? null, tokenId: movement.tokenId ?? null })),
      },
    };
  }

  const nativeOnly = known.every((movement) => movement.assetType === "native");
  if (direction === "out") {
    return {
      eventType: nativeOnly ? "cash_out_native_internal" : "cash_out_token_transfer",
      eventFamily: "cashflow",
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: ["third_party_transaction"],
      evidence: { sourceClassifier: "third-party-guard", source: "transfer_from_wallet", movementCount: known.length },
    };
  }
  return {
    eventType: nativeOnly ? "cash_in_native_internal" : "cash_in_token_transfer",
    eventFamily: "cashflow",
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: ["third_party_transaction"],
    evidence: {
      sourceClassifier: "third-party-guard",
      source: nativeOnly ? "internal_transfer_to_wallet" : "transfer_to_wallet",
      movementCount: known.length,
    },
  };
}

/**
 * Movements a third-party transaction contributes to its domain event: only the
 * wallet's own successful ones. The rest of the transaction belongs to others
 * (kept in canonical evidence for audit) and must not reach accounting or
 * enrichment. Zero amounts are only kept on excluded events, as visibility.
 */
export function thirdPartyEventMovements<T extends { direction?: string; movementKind?: string; amountRaw: string | null }>(
  movements: T[],
  coverageStatus: EngineV2Classification["coverageStatus"],
) {
  return movements.filter((movement) => (movement.direction === "in" || movement.direction === "out")
    && movement.movementKind !== "failed_internal_transfer"
    && (coverageStatus === "excluded" || !isZeroAmount(movement.amountRaw)));
}

function isZeroAmount(amountRaw: string | null | undefined) {
  if (amountRaw === null || amountRaw === undefined) return false;
  try {
    return BigInt(amountRaw) === 0n;
  } catch {
    return false;
  }
}

/** Registry evidence, plus the basic pools and gauges verified on chain, which are Aero's. */
function protocolVersionsOf(chainId: number, tx: MoralisDecodedTransaction, facts: AeroBasicFacts): ProtocolVersion[] {
  const versions = resolveTransactionProtocolVersions(chainId, tx);
  const verified = [tx.to_address, ...(tx.logs ?? []).map((log) => log.address)]
    .map((address) => address?.toLowerCase() ?? "")
    .some((address) => facts.pools.has(address) || facts.gauges.has(address));
  return verified && !versions.includes("aero") ? [...versions, "aero" as const].sort() : versions;
}

const UNVERIFIED_REASON = "basic_pool_verification_unavailable";

/** What was classified without a verification that could not be read is not complete. */
function withUnverifiedReason(classification: EngineV2Classification): EngineV2Classification {
  return {
    ...classification,
    coverageStatus: classification.coverageStatus === "full" ? "partial" : classification.coverageStatus,
    confidence: classification.confidence === "high" ? "medium" : classification.confidence,
    reasonCodes: [...new Set([...classification.reasonCodes, UNVERIFIED_REASON])],
  };
}

/** A protocol call that stays unresolved: nothing is booked and what moved is evidence only. */
function asUnresolvedCall(
  classification: EngineV2Classification,
  input: { tx: MoralisDecodedTransaction; walletAddress: Address },
): EngineV2Classification {
  const walletMovements = extractCanonicalMovements({ walletAddress: input.walletAddress, transaction: input.tx })
    .filter((movement) => (movement.direction === "in" || movement.direction === "out")
      && movement.movementKind !== "failed_internal_transfer")
    .map(toEventMovement);
  return {
    ...classification,
    coverageStatus: "unresolved",
    confidence: "none",
    movements: [],
    metadataJson: { ...(classification.metadataJson ?? {}), walletMovements },
  };
}

/**
 * Records the protocol version evidenced by the transaction on the event. It is
 * null without registry evidence, and also when both generations take part, in
 * which case `protocolVersions` lists them.
 */
function withProtocolVersion(
  classification: EngineV2Classification,
  versions: ProtocolVersion[],
): EngineV2Classification {
  const fields = {
    protocolVersion: versions.length === 1 ? versions[0] : null,
    ...(versions.length > 1 ? { protocolVersions: versions } : {}),
  };
  return {
    ...classification,
    evidence: { ...classification.evidence, ...fields },
    metadataJson: { ...(classification.metadataJson ?? {}), ...fields },
  };
}

/**
 * A call to an Aero contract that no classifier recognizes is unresolved (S12):
 * nothing of it is booked, and what moved stays as evidence only.
 */
function unresolvedAeroCall(
  classification: EngineV2Classification,
  input: { tx: MoralisDecodedTransaction; walletAddress: Address; chainId: number; basicFacts: AeroBasicFacts },
): EngineV2Classification {
  if (classification.eventType !== "protocol_contract_call_unmapped"
    || lookupAeroContract(input.chainId, input.tx.to_address, input.basicFacts)?.protocolVersion !== "aero") return classification;
  return asUnresolvedCall(classification, input);
}

export function classifyTransactionsChronologically(input: {
  transactions: MoralisDecodedTransaction[];
  walletAddress: Address;
  chainId: number;
  registry?: Map<Address, AbiRegistryEntry>;
  /** Earlier transactions of the wallet: context for position state, never classified. */
  historyTransactions?: MoralisDecodedTransaction[];
  /** Basic pools and gauges the caller verified on chain. */
  basicFacts?: AeroBasicFacts;
}) {
  const registry = input.registry ?? new Map();
  const basicFacts = input.basicFacts ?? NO_AERO_BASIC_FACTS;
  const positionsBefore = buildPositionLedger({
    transactions: sortDecodedTransactionsChronologically(
      dedupeDecodedTransactions([...input.transactions, ...(input.historyTransactions ?? [])]),
    ),
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    registry,
  });
  const classify = (tx: MoralisDecodedTransaction): EngineV2Classification[] => {
    if (isThirdPartyTransaction(tx, input.walletAddress)) {
      return [classifyThirdPartyTransaction({ tx, walletAddress: input.walletAddress, chainId: input.chainId, registry })];
    }
    const aero = {
      tx, walletAddress: input.walletAddress, chainId: input.chainId, positionsBefore: positionsBefore(tx.hash), basicFacts,
    };
    const candidates = basicFacts.unavailable.size > 0 ? aeroBasicCandidates(aero) : null;
    const unverified = [...candidates?.pools ?? [], ...candidates?.gauges ?? []]
      .some((address) => basicFacts.unavailable.has(address));
    const classified = classifyAeroDirectTransaction(aero) ?? classifyAeroTransaction(aero);
    if (classified) return unverified ? classified.map(withUnverifiedReason) : classified;
    const fallback = unresolvedAeroCall(
      classifyManualDepositTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyStrategyTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyGovernanceTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyBaseTransaction({ tx, walletAddress: input.walletAddress, registry, chainId: input.chainId }),
      { tx, walletAddress: input.walletAddress, chainId: input.chainId, basicFacts },
    );
    if (!unverified) return [fallback];
    // The called contract may be the protocol's: no other reading of the call is a safe answer, and
    // it is never turned into capital in or out (S3).
    return [withUnverifiedReason(
      asUnresolvedCall({ ...fallback, eventType: "protocol_contract_call_unmapped", eventFamily: "activity" }, aero),
    )];
  };
  return sortDecodedTransactionsChronologically(dedupeDecodedTransactions(input.transactions)).map((tx, index): EngineV2ClassifiedTransaction => {
    const versions = protocolVersionsOf(input.chainId, tx, basicFacts);
    const [classification, ...additional] = classify(tx).map((item) => withProtocolVersion(item, versions));
    return {
      tx,
      sequenceIndex: index,
      classification: classification!,
      ...(additional.length > 0 ? { additionalClassifications: additional } : {}),
    };
  });
}
