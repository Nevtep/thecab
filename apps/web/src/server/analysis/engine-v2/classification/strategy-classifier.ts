import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";

import { decodeAbiParameters, toEventSelector } from "viem";

import { classifyBaseTransaction, type EngineV2Classification } from "./base-classifiers";

/** `LpWrapper.Withdraw(sender, recipient, pool, amount0, amount1, lpAmount, totalSupply)`, as in the bundled ABI. */
const WRAPPER_WITHDRAW_TOPIC = toEventSelector("Withdraw(address,address,address,uint256,uint256,uint256,uint256)");

const topicAddress = (topic: string | null | undefined) => (topic && /^0x[0-9a-fA-F]{64}$/.test(topic) ? `0x${topic.slice(26)}`.toLowerCase() : null);

/**
 * The wrapper's own `Withdraw` quantities (spec 021 D7). They split principal from emissions when a pool token
 * is also paid as emissions. Always a list on a withdrawal: empty means none was found, so a row analyzed before
 * this field existed (no list) is never read as zero.
 */
function wrapperWithdraws(input: { tx: MoralisDecodedTransaction; walletAddress: Address }) {
  const wallet = input.walletAddress.toLowerCase();
  const found: Array<{ wrapperAddress: string; recipientIsWallet: boolean; logIndex: number | null; amount0Raw: string; amount1Raw: string }> = [];
  for (const log of input.tx.logs ?? []) {
    if (log.topic0?.toLowerCase() !== WRAPPER_WITHDRAW_TOPIC || !log.address) continue;
    try {
      const [amount0, amount1] = decodeAbiParameters(
        [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
        (log.data ?? "0x") as `0x${string}`,
      );
      const logIndex = log.log_index === null || log.log_index === undefined ? null : Number(log.log_index);
      found.push({
        wrapperAddress: log.address.toLowerCase(),
        recipientIsWallet: topicAddress(log.topic2) === wallet,
        logIndex: logIndex !== null && Number.isFinite(logIndex) ? logIndex : null,
        amount0Raw: amount0.toString(),
        amount1Raw: amount1.toString(),
      });
    } catch {
      // A log that does not decode leaves no quantity: the exit stays unresolved downstream.
    }
  }
  return found;
}

export function classifyStrategyTransaction(input: {
  tx: MoralisDecodedTransaction;
  walletAddress: Address;
  registry: Map<Address, AbiRegistryEntry>;
}): EngineV2Classification | null {
  const classification = classifyBaseTransaction(input);
  if (!classification.eventType.startsWith("strategy_")) return null;

  return {
    ...classification,
    eventFamily: "strategy",
    evidence: {
      ...classification.evidence,
      identityRule: "explicit_wrapper_or_share_contract",
      manualDepositExcluded: true,
      ...(classification.eventType === "strategy_withdraw" ? { wrapperWithdraws: wrapperWithdraws(input) } : {}),
    },
  };
}

