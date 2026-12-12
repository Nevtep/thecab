import { walletInterchainDeliveries, warpRouteDeliveries } from "@/server/protocols/aero/hyperlane";
import { toFunctionSelector } from "viem";
import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
import { isCoreChainToken } from "@/chains/chains";
import { resolveKnownProtocolAssetMatch } from "@/server/asset-trust/knownProtocolAssets";
import { NO_AERO_BASIC_FACTS, type AeroBasicFacts } from "@/server/protocols/aero/catalog";
import { listProtocolContracts, lookupProtocolContract, resolveTransactionProtocolVersions, type ProtocolVersion } from "@/server/protocols/registry";
import { dedupeDecodedTransactions, sortDecodedTransactionsChronologically } from "@/server/analysis/engine-v2/collection";

import { isPoolShareTokenCall, lookupAeroContract } from "./aero-basic-contracts";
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
 * - Only known fungible assets in: capital in (cash-in), unless the wallet's own
 *   Hyperlane interchain account delivers them: then they come back from a
 *   bridge of the wallet (`bridge_transfer_in`, see protocols/aero/hyperlane.ts).
 *   A warp-route delivery is a `bridge_transfer_in` only when its `messageId` is
 *   one the wallet dispatched on another chain (`crossChainMessages`); otherwise
 *   it is unresolved (`bridge_origin_unlinked`), never capital in by default.
 * - Only known fungible assets out: capital out (product spec: a transfer out
 *   of the wallet is a cash out).
 * - Only known protocol NFTs in (positions, locks): received by transfer; the
 *   NFT's origin needs identity backfill, so it is not capital in.
 * - Anything else (in and out together, known and unknown mixed, NFTs out):
 *   unresolved, because the transaction gives no wallet-scoped evidence.
 */
/**
 * Inflows a warp route delivered to the wallet: the token leaves the route (a
 * collateral route) or is minted by it (a synthetic one) inside the delivery.
 * Null when the transaction has no such delivery.
 */
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function warpRouteDelivery(input: {
  tx: MoralisDecodedTransaction;
  chainId: number;
  wallet: string;
  known: ReturnType<typeof extractCanonicalMovements>;
  crossChainMessages?: CrossChainMessages;
}): EngineV2Classification | null {
  const deliveries = warpRouteDeliveries({ tx: input.tx, chainId: input.chainId, wallet: input.wallet });
  if (deliveries.length === 0) return null;
  const indexOf = (movement: (typeof input.known)[number]) => (movement.evidenceJson as { logIndex?: unknown } | null)?.logIndex;
  const deliveryOf = (movement: (typeof input.known)[number]) => deliveries.find((delivery) => {
    const index = indexOf(movement);
    return index !== null && index !== undefined && Number(index) > delivery.fromLogIndex && Number(index) < delivery.toLogIndex
      && (movement.fromAddress === delivery.route || (movement.fromAddress === ZERO_ADDRESS && movement.tokenAddress?.toLowerCase() === delivery.route));
  });
  const delivered = input.known.filter((movement) => deliveryOf(movement));
  // A native delivery is an internal transfer without a log index: with a warp delivery to the
  // wallet in the transaction it cannot be scoped either way, so it is neither capital nor a bridge.
  if (delivered.length === 0 && input.known.some((movement) => movement.assetType === "native")) {
    return {
      ...unattributed("bridge_delivery_attribution_unavailable"),
      evidence: { sourceClassifier: "hyperlane-warp-delivery", deliveries: deliveries.map(({ origin, route, messageId }) => ({ origin, route, messageId })) },
    };
  }
  if (delivered.length === 0) return null;
  if (delivered.length !== input.known.length) return unattributed("bridge_delivery_mixed_with_other_inflows");
  const used = [...new Set(delivered.map((movement) => deliveryOf(movement)!))];
  const metadataJson = used.length === 1
    ? { messageId: used[0]!.messageId, originDomain: used[0]!.origin, route: used[0]!.route }
    : { messageIds: used.map((delivery) => delivery.messageId) };
  const evidence = { sourceClassifier: "hyperlane-warp-delivery", deliveries: used.map(({ origin, route, messageId }) => ({ origin, route, messageId })) };
  const linked = used.every((delivery) => input.crossChainMessages?.dispatched.has(delivery.messageId));
  if (!linked) return { ...unattributed("bridge_origin_unlinked"), evidence, metadataJson };
  return {
    eventType: "bridge_transfer_in",
    eventFamily: "transfer",
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: ["third_party_transaction"],
    evidence: { ...evidence, source: "transfer_to_wallet", movementCount: delivered.length },
    metadataJson,
  };
}

/** Hyperlane `messageId`s of the wallet's bridges recorded on its other chains. */
export type CrossChainMessages = {
  /** Sent by the wallet's own bridges (`bridge_transfer_out`, `bridge_remote_call`). */
  dispatched: ReadonlySet<string>;
  /** Delivered to the wallet (warp-route deliveries, linked or not). */
  delivered: ReadonlySet<string>;
};

export const NO_CROSS_CHAIN_MESSAGES: CrossChainMessages = { dispatched: new Set(), delivered: new Set() };

export function classifyThirdPartyTransaction(input: {
  tx: MoralisDecodedTransaction;
  walletAddress: Address;
  chainId: number;
  registry: Map<Address, AbiRegistryEntry>;
  crossChainMessages?: CrossChainMessages;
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
  const warp = warpRouteDelivery({ tx: input.tx, chainId: input.chainId, wallet, known, crossChainMessages: input.crossChainMessages });
  if (warp) return warp;
  const deliveries = walletInterchainDeliveries({ tx: input.tx, chainId: input.chainId, wallet });
  // Only what moved inside the execution of the wallet's own delivery came back from its bridge.
  const delivered = known.filter((movement) => {
    const index = (movement.evidenceJson as { logIndex?: unknown } | null)?.logIndex;
    if (index === null || index === undefined) return false;
    return deliveries.some((delivery) => Number(index) > delivery.fromLogIndex && Number(index) < delivery.toLogIndex);
  });
  if (delivered.length > 0 && delivered.length !== known.length) return unattributed("bridge_delivery_mixed_with_other_inflows");
  // Native transfers carry no log index: with an own delivery in the transaction they cannot be attributed either way.
  if (deliveries.length > 0 && delivered.length === 0 && known.some((movement) => movement.assetType === "native")) {
    return unattributed("bridge_delivery_attribution_unavailable");
  }
  if (delivered.length > 0) {
    return {
      eventType: "bridge_transfer_in",
      eventFamily: "transfer",
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: ["third_party_transaction"],
      evidence: {
        sourceClassifier: "hyperlane-delivery",
        source: "transfer_to_wallet",
        movementCount: known.length,
        deliveries: deliveries.map(({ origin, remoteRouter, account }) => ({ origin, remoteRouter, account })),
      },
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

const NFT_TRANSFER_SELECTORS = new Set([
  "transferFrom(address,address,uint256)",
  "safeTransferFrom(address,address,uint256)",
  "safeTransferFrom(address,address,uint256,bytes)",
].map((signature) => toFunctionSelector(`function ${signature}`)));

/** The wallet itself sending a lock or position NFT to an address that is not a protocol contract. */
function nftSentByTransfer(input: { tx: MoralisDecodedTransaction; walletAddress: string; chainId: number }): EngineV2Classification | null {
  const contract = lookupProtocolContract(input.chainId, input.tx.to_address);
  if (input.tx.receipt_status !== "1" || (contract?.role !== "voting_escrow" && contract?.role !== "position_manager")) return null;
  if (!NFT_TRANSFER_SELECTORS.has((input.tx.input ?? "0x").slice(0, 10).toLowerCase() as `0x${string}`)) return null;
  const wallet = input.walletAddress.toLowerCase();
  const sent = extractCanonicalMovements({ walletAddress: wallet, transaction: input.tx })
    .filter((movement) => movement.assetType === "erc721" && movement.direction === "out"
      && movement.tokenAddress?.toLowerCase() === contract.address);
  const [nft] = sent;
  if (sent.length !== 1 || !nft?.tokenId || !nft.toAddress || lookupProtocolContract(input.chainId, nft.toAddress)) return null;
  return {
    eventType: "nft_sent_by_transfer",
    eventFamily: "activity",
    coverageStatus: "partial",
    confidence: "high",
    reasonCodes: ["transferred_to_external_wallet"],
    evidence: { sourceClassifier: "nft-transfer", tokenId: nft.tokenId },
    metadataJson: contract.role === "voting_escrow"
      ? { votingEscrowAddress: contract.address, lockTokenId: nft.tokenId, tokenId: nft.tokenId, toAddress: nft.toAddress }
      : { positionManagerAddress: contract.address, tokenId: nft.tokenId, depositId: `${input.chainId}:${contract.address}:${nft.tokenId}`, toAddress: nft.toAddress },
    movements: [toEventMovement(nft)],
  };
}

/** Params of a decoded log by name. */
const logParams = (log: NonNullable<MoralisDecodedTransaction["logs"]>[number]) =>
  new Map((log.decoded_event?.params ?? []).map((param) => [param.name ?? "", String(param.value)]));

/**
 * The rebase distributor logs one `Claimed` per lock, whatever call claimed it. A single
 * rebase claim stays as classified; any other shape records each logged rebase.
 */
function withRebaseClaims(
  tx: MoralisDecodedTransaction,
  registry: Map<Address, AbiRegistryEntry>,
  classified: EngineV2Classification[],
): EngineV2Classification[] {
  const claims = (tx.logs ?? []).flatMap((log) => {
    const entry = registry.get(log.address?.toLowerCase() as Address);
    if (entry?.expectedKind !== "governance-rebase" || log.decoded_event?.label !== "Claimed") return [];
    const params = logParams(log);
    const tokenId = params.get("tokenId");
    const amountRaw = params.get("amount");
    return tokenId && amountRaw && amountRaw !== "0" ? [{ tokenId, amountRaw, distributor: entry.address }] : [];
  });
  if (tx.receipt_status !== "1" || claims.length === 0) return classified;
  if (claims.length === 1 && classified.some((item) => item.eventType === "governance_rebase_claim")) return classified;
  const escrow = listProtocolContracts({ chainId: 8453, role: "voting_escrow", protocolVersion: "aerodrome" })[0]?.address;
  const token = listProtocolContracts({ chainId: 8453, role: "aero_token", protocolVersion: "aerodrome" })[0]?.address;
  const rebases = claims.map((claim, index): EngineV2Classification => ({
    eventType: "governance_rebase_claim",
    eventFamily: "governance",
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    evidence: { sourceClassifier: "rebase-distributor-log", tokenId: claim.tokenId },
    metadataJson: {
      tokenId: claim.tokenId,
      lockTokenId: claim.tokenId,
      votingEscrowAddress: escrow,
      claimContract: claim.distributor,
      rewardType: "rebase",
      rewardId: `${tx.hash.toLowerCase()}:governance_rebase_claim:${index}`,
      tokenAddress: token,
      amountRaw: claim.amountRaw,
    },
    movements: [],
  }));
  // A call to the distributor is nothing but the claim: it has no other event to keep.
  const claimOnly = registry.get(tx.to_address?.toLowerCase() as Address)?.expectedKind === "governance-rebase";
  const others = claimOnly ? [] : classified.filter((item) => item.eventType !== "governance_rebase_claim");
  return [...others, ...rebases];
}

/** Registry evidence, plus the pools and gauges of the Aero catalog, which are Aero's. */
function protocolVersionsOf(chainId: number, tx: MoralisDecodedTransaction, facts: AeroBasicFacts): ProtocolVersion[] {
  const versions = resolveTransactionProtocolVersions(chainId, tx);
  const verified = [tx.to_address, ...(tx.logs ?? []).map((log) => log.address)]
    .map((address) => address?.toLowerCase() ?? "")
    .some((address) => facts.catalog.pools.has(address) || facts.catalog.gauges.has(address));
  return verified && !versions.includes("aero") ? [...versions, "aero" as const].sort() : versions;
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
  if (isPoolShareTokenCall(input.tx, input.basicFacts)) return classification;
  const target = lookupAeroContract(input.chainId, input.tx.to_address, input.basicFacts);
  // The base fallbacks only know registry entries: for a catalog contract, tokens
  // that went into it must not read as capital leaving the wallet either (S3).
  const fallback = target && !lookupProtocolContract(input.chainId, input.tx.to_address)
    && (classification.eventType === "cash_out_token_transfer" || classification.eventType === "unclassified_transaction");
  if (target?.protocolVersion !== "aero"
    || (classification.eventType !== "protocol_contract_call_unmapped" && !fallback)) return classification;
  const walletMovements = extractCanonicalMovements({ walletAddress: input.walletAddress, transaction: input.tx })
    .filter((movement) => (movement.direction === "in" || movement.direction === "out")
      && movement.movementKind !== "failed_internal_transfer")
    .map(toEventMovement);
  return {
    ...classification,
    eventType: "protocol_contract_call_unmapped",
    eventFamily: "activity",
    coverageStatus: "unresolved",
    confidence: "none",
    movements: [],
    metadataJson: { ...(classification.metadataJson ?? {}), walletMovements },
  };
}

export function classifyTransactionsChronologically(input: {
  transactions: MoralisDecodedTransaction[];
  walletAddress: Address;
  chainId: number;
  registry?: Map<Address, AbiRegistryEntry>;
  /** Earlier transactions of the wallet: context for position state, never classified. */
  historyTransactions?: MoralisDecodedTransaction[];
  /** The Aero catalog and the basic pools the wallet touched, as the caller read them. */
  basicFacts?: AeroBasicFacts;
  /** The wallet's Hyperlane messages recorded on its other chains: they link the two ends of a bridge. */
  crossChainMessages?: CrossChainMessages;
}) {
  const crossChainMessages = input.crossChainMessages ?? NO_CROSS_CHAIN_MESSAGES;
  const registry = input.registry ?? new Map();
  const basicFacts = input.basicFacts ?? NO_AERO_BASIC_FACTS;
  const positionsBefore = buildPositionLedger({
    transactions: sortDecodedTransactionsChronologically(
      dedupeDecodedTransactions([...input.transactions, ...(input.historyTransactions ?? [])]),
    ),
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    registry,
    gauges: basicFacts.catalog.gauges,
  });
  const classifyCall = (tx: MoralisDecodedTransaction): EngineV2Classification[] => {
    if (isThirdPartyTransaction(tx, input.walletAddress)) {
      return [classifyThirdPartyTransaction({ tx, walletAddress: input.walletAddress, chainId: input.chainId, registry, crossChainMessages })];
    }
    const aero = {
      tx, walletAddress: input.walletAddress, chainId: input.chainId, positionsBefore: positionsBefore(tx.hash), basicFacts,
      deliveredMessages: crossChainMessages.delivered,
    };
    return classifyAeroDirectTransaction(aero) ?? classifyAeroTransaction(aero) ?? [unresolvedAeroCall(
      classifyManualDepositTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyStrategyTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyGovernanceTransaction({ tx, walletAddress: input.walletAddress, registry, gauges: basicFacts.catalog.gauges }) ??
      classifyBaseTransaction({ tx, walletAddress: input.walletAddress, registry, chainId: input.chainId }),
      { tx, walletAddress: input.walletAddress, chainId: input.chainId, basicFacts },
    )];
  };
  const classify = (tx: MoralisDecodedTransaction): EngineV2Classification[] => {
    if (isThirdPartyTransaction(tx, input.walletAddress)) return classifyCall(tx);
    const sent = nftSentByTransfer({ tx, walletAddress: input.walletAddress, chainId: input.chainId });
    return sent ? [sent] : withRebaseClaims(tx, registry, classifyCall(tx));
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
