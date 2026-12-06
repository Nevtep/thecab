import { decodeEventLog, toEventSignature, type Abi, type AbiEvent } from "viem";

import type { AbiRegistryEntry, Address, MoralisDecodedLog, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";

type DecodedEvent = NonNullable<MoralisDecodedLog["decoded_event"]>;

function jsonSafe(value: unknown): string {
  return typeof value === "bigint" ? value.toString() : typeof value === "string" ? value : JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

/**
 * Decodes one log with the ABI of the contract that emitted it. Returns null when
 * the emitter has no ABI or the log does not match any of its events: nothing is
 * guessed.
 */
export function decodeLogWithRegistry(log: MoralisDecodedLog, registry: Map<Address, AbiRegistryEntry>): DecodedEvent | null {
  const address = log.address?.toLowerCase() as Address | undefined;
  const entry = address ? registry.get(address) : undefined;
  const topics = [log.topic0, log.topic1, log.topic2, log.topic3].filter((topic): topic is string => typeof topic === "string");
  if (!entry || topics.length === 0) return null;
  try {
    const decoded = decodeEventLog({
      abi: entry.abi as Abi,
      topics: topics as [`0x${string}`, ...`0x${string}`[]],
      data: (log.data ?? "0x") as `0x${string}`,
    });
    if (!decoded.eventName) return null;
    const item = (entry.abi as Abi).find(
      (candidate): candidate is AbiEvent => candidate.type === "event" && candidate.name === decoded.eventName,
    );
    if (!item) return null;
    const args = (decoded.args ?? {}) as Record<string, unknown>;
    return {
      label: decoded.eventName,
      signature: toEventSignature(item),
      type: "event",
      params: item.inputs.map((input, index) => ({
        name: input.name ?? String(index),
        value: jsonSafe(Array.isArray(decoded.args) ? (decoded.args as unknown[])[index] : args[input.name ?? ""]),
        type: input.type,
      })),
    };
  } catch {
    return null;
  }
}

/** Fills `decoded_event` for logs that normalization left undecoded. Never overwrites an existing decode. */
export function decodeTransactionLogs(
  tx: MoralisDecodedTransaction,
  registry: Map<Address, AbiRegistryEntry>,
): MoralisDecodedTransaction {
  if (!tx.logs?.length) return tx;
  return {
    ...tx,
    logs: tx.logs.map((log) => (log.decoded_event ? log : { ...log, decoded_event: decodeLogWithRegistry(log, registry) })),
  };
}
