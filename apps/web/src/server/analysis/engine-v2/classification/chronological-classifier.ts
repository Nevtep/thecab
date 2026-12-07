import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
import { CORE_BASE_TOKENS } from "@/server/analysis/decoded-history/constants";
import { lookupProtocolContract } from "@/server/protocols/registry";
import { dedupeDecodedTransactions, sortDecodedTransactionsChronologically } from "@/server/analysis/engine-v2/collection";

import { classifyBaseTransaction, type EngineV2Classification } from "./base-classifiers";
import { classifyGovernanceTransaction } from "./governance-classifier";
import { classifyManualDepositTransaction } from "./manual-deposit-classifier";
import { classifyStrategyTransaction } from "./strategy-classifier";

export type EngineV2ClassifiedTransaction = {
  tx: MoralisDecodedTransaction;
  sequenceIndex: number;
  classification: EngineV2Classification;
};

const BASE_CHAIN_ID = 8453;
const KNOWN_PROTOCOL_ROLES = new Set(["aero_token", "voting_escrow", "position_manager"]);
const KNOWN_ASSET_KINDS = new Set(["token", "pool", "position-manager", "strategy-wrapper", "governance-lock"]);

/**
 * An asset is known when a registry says what it is: a core token of the
 * chain, an Aero protocol token or NFT contract, or a token, pool, position or
 * lock contract from the ABI registry. Anything else arriving unsolicited is
 * treated as spam (engine plan, "Trust/Spam/Airdrop Classifier").
 */
function isKnownAsset(input: {
  tokenAddress: string | null;
  chainId: number;
  registry: Map<Address, AbiRegistryEntry>;
}) {
  const token = input.tokenAddress?.toLowerCase();
  if (!token) return false;
  if (input.chainId === BASE_CHAIN_ID && CORE_BASE_TOKENS.has(token)) return true;
  const protocolContract = lookupProtocolContract(input.chainId, token);
  if (protocolContract && KNOWN_PROTOCOL_ROLES.has(protocolContract.role)) return true;
  const entry = input.registry.get(token as Address);
  return Boolean(entry && entry.chainId === input.chainId && KNOWN_ASSET_KINDS.has(entry.expectedKind));
}

export function isThirdPartyTransaction(tx: MoralisDecodedTransaction, walletAddress: Address) {
  const wallet = walletAddress.toLowerCase();
  return tx.from_address?.toLowerCase() !== wallet && tx.to_address?.toLowerCase() !== wallet;
}

/**
 * A transaction neither sent by nor sent to the wallet reaches history because
 * one of its transfers (internal ETH, ERC-20 or ERC-721) names the wallet. Its
 * calls belong to someone else, so protocol activity is never inferred from it
 * and only the wallet's own movements are attributed. A movement only has an
 * economic effect when it moves a non-zero amount of a known asset: an unknown
 * contract can emit any `Transfer` it wants (address poisoning fakes transfers
 * "from" the wallet), and a zero-amount transfer moves nothing.
 * - No movement naming the wallet: unresolved (no wallet-scoped evidence).
 * - No movement with an economic effect: unsolicited spam, excluded.
 * - Only inbound known assets: capital in (cash-in).
 * - A known asset taken out, or known and unknown assets mixed: unresolved,
 *   because the transaction gives no wallet-scoped evidence of what happened.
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
  if (namedMovements.length === 0) {
    return {
      eventType: "third_party_transaction_unattributed",
      eventFamily: "activity",
      coverageStatus: "unresolved",
      confidence: "none",
      reasonCodes: ["third_party_transaction", "no_wallet_scoped_evidence"],
      evidence: { sourceClassifier: "third-party-guard" },
    };
  }
  const walletMovements = namedMovements.filter((movement) => !isZeroAmount(movement.amountRaw));
  const isKnown = (movement: (typeof walletMovements)[number]) => movement.assetType === "native"
    || isKnownAsset({ tokenAddress: movement.tokenAddress ?? null, chainId: input.chainId, registry: input.registry });
  const known = walletMovements.filter(isKnown);
  const unknownCount = walletMovements.length - known.length;

  if (known.length === 0) {
    return {
      eventType: "excluded_spam",
      eventFamily: "activity",
      coverageStatus: "excluded",
      confidence: "high",
      reasonCodes: ["excluded_spam", unknownCount > 0 ? "unsolicited_unknown_asset" : "no_economic_effect"],
      evidence: {
        sourceClassifier: "third-party-guard",
        tokenAddresses: [...new Set(walletMovements.map((movement) => movement.tokenAddress ?? null))],
      },
    };
  }
  if (unknownCount > 0 || known.some((movement) => movement.direction === "out")) {
    return {
      eventType: "third_party_transaction_unattributed",
      eventFamily: "activity",
      coverageStatus: "unresolved",
      confidence: "none",
      reasonCodes: ["third_party_transaction", unknownCount > 0 ? "mixed_known_and_unknown_assets" : "known_asset_out"],
      evidence: { sourceClassifier: "third-party-guard" },
    };
  }
  const nativeOnly = known.every((movement) => movement.assetType === "native");
  return {
    eventType: nativeOnly ? "cash_in_native_internal" : "cash_in_token_transfer",
    eventFamily: "cashflow",
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: ["third_party_transaction"],
    evidence: {
      sourceClassifier: "third-party-guard",
      source: nativeOnly ? "internal_transfer_to_wallet" : "transfer_to_wallet",
      inboundMovementCount: known.length,
    },
  };
}

function isZeroAmount(amountRaw: string | null | undefined) {
  if (amountRaw === null || amountRaw === undefined) return false;
  try {
    return BigInt(amountRaw) === 0n;
  } catch {
    return false;
  }
}

export function classifyTransactionsChronologically(input: {
  transactions: MoralisDecodedTransaction[];
  walletAddress: Address;
  chainId: number;
  registry?: Map<Address, AbiRegistryEntry>;
}) {
  const registry = input.registry ?? new Map();
  return sortDecodedTransactionsChronologically(dedupeDecodedTransactions(input.transactions)).map((tx, index): EngineV2ClassifiedTransaction => ({
    tx,
    sequenceIndex: index,
    classification: isThirdPartyTransaction(tx, input.walletAddress)
      ? classifyThirdPartyTransaction({ tx, walletAddress: input.walletAddress, chainId: input.chainId, registry })
      : (
      classifyManualDepositTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyStrategyTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyGovernanceTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyBaseTransaction({ tx, walletAddress: input.walletAddress, registry })
    ),
  }));
}
