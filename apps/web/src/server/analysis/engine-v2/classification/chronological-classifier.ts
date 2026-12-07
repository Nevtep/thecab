import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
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

/**
 * A transaction neither sent by nor sent to the wallet only reaches history
 * because it paid the wallet through an internal transfer. Its calls belong to
 * someone else, so only the ETH the wallet received is attributed; protocol
 * activity is never inferred from it.
 */
export function isThirdPartyTransaction(tx: MoralisDecodedTransaction, walletAddress: Address) {
  const wallet = walletAddress.toLowerCase();
  return tx.from_address?.toLowerCase() !== wallet && tx.to_address?.toLowerCase() !== wallet;
}

export function classifyThirdPartyTransaction(input: {
  tx: MoralisDecodedTransaction;
  walletAddress: Address;
}): EngineV2Classification {
  const wallet = input.walletAddress.toLowerCase();
  const walletMovements = extractCanonicalMovements({ walletAddress: wallet, transaction: input.tx })
    .filter((movement) => movement.direction === "in" || movement.direction === "out");
  const onlyInboundNative = walletMovements.length > 0 && walletMovements.every((movement) => (
    movement.direction === "in" && movement.assetType === "native" && movement.movementKind === "internal_transfer"
  ));
  if (!onlyInboundNative) {
    // Mixed flows (e.g. a solver spending approved tokens and refunding ETH)
    // need wallet-scoped evidence that a third-party transaction does not give.
    return {
      eventType: "third_party_transaction_unattributed",
      eventFamily: "activity",
      coverageStatus: "unresolved",
      confidence: "none",
      reasonCodes: walletMovements.length > 0
        ? ["third_party_transaction", "mixed_wallet_flows"]
        : ["third_party_transaction", "no_wallet_scoped_evidence"],
      evidence: { sourceClassifier: "third-party-guard" },
    };
  }
  const receivedWei = (input.tx.internal_transactions ?? [])
    .filter((transfer) => !transfer.error && transfer.to?.toLowerCase() === wallet)
    .reduce((total, transfer) => {
      try {
        return total + BigInt(transfer.value ?? "0");
      } catch {
        return total;
      }
    }, 0n);
  if (receivedWei > 0n) {
    return {
      eventType: "cash_in_native_internal",
      eventFamily: "cashflow",
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: ["third_party_transaction"],
      evidence: { sourceClassifier: "third-party-guard", source: "internal_transfer_to_wallet", receivedWei: receivedWei.toString() },
    };
  }
  return {
    eventType: "third_party_transaction_unattributed",
    eventFamily: "activity",
    coverageStatus: "unresolved",
    confidence: "none",
    reasonCodes: ["third_party_transaction", "no_wallet_scoped_evidence"],
    evidence: { sourceClassifier: "third-party-guard" },
  };
}

export function classifyTransactionsChronologically(input: {
  transactions: MoralisDecodedTransaction[];
  walletAddress: Address;
  registry?: Map<Address, AbiRegistryEntry>;
}) {
  const registry = input.registry ?? new Map();
  return sortDecodedTransactionsChronologically(dedupeDecodedTransactions(input.transactions)).map((tx, index): EngineV2ClassifiedTransaction => ({
    tx,
    sequenceIndex: index,
    classification: isThirdPartyTransaction(tx, input.walletAddress)
      ? classifyThirdPartyTransaction({ tx, walletAddress: input.walletAddress })
      : (
      classifyManualDepositTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyStrategyTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyGovernanceTransaction({ tx, walletAddress: input.walletAddress, registry }) ??
      classifyBaseTransaction({ tx, walletAddress: input.walletAddress, registry })
    ),
  }));
}
