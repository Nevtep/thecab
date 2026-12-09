import { decodeEventLog, toEventSelector, toEventSignature, type Abi, type AbiEvent } from "viem";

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
    // Match by selector, not by name: overloaded events share a name but not a signature.
    const selector = topics[0].toLowerCase();
    const item = (entry.abi as Abi).find(
      (candidate): candidate is AbiEvent => candidate.type === "event"
        && !candidate.anonymous
        && toEventSelector(candidate).toLowerCase() === selector,
    );
    if (!item) return null;
    const args = (decoded.args ?? {}) as Record<string, unknown>;
    return {
      label: decoded.eventName,
      signature: toEventSignature(item),
      type: "event",
      params: item.inputs.map((input, index) => {
        const value = jsonSafe(Array.isArray(decoded.args) ? (decoded.args as unknown[])[index] : args[input.name ?? ""]);
        // Addresses are stored lowercase, like every other address in the engine.
        return { name: input.name ?? String(index), value: input.type === "address" ? value.toLowerCase() : value, type: input.type };
      }),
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

export type CanonicalLogDecodeUpdate = {
  txHash: string;
  logIndex: number;
  decodedEventJson: DecodedEvent;
};

/**
 * Canonical logs are persisted before the ABI registry exists, so events other
 * than Transfer/Approval are stored undecoded. Returns the logs that the emitter
 * ABI can now decode; logs that already carry a decode are never overwritten.
 */
export function canonicalLogDecodeUpdates(
  transactions: MoralisDecodedTransaction[],
  registry: Map<Address, AbiRegistryEntry>,
): CanonicalLogDecodeUpdate[] {
  const updates: CanonicalLogDecodeUpdate[] = [];
  for (const tx of transactions) {
    for (const [index, log] of (tx.logs ?? []).entries()) {
      if (log.decoded_event) continue;
      const decoded = decodeLogWithRegistry(log, registry);
      if (!decoded) continue;
      updates.push({ txHash: tx.hash.toLowerCase(), logIndex: Number(log.log_index ?? index), decodedEventJson: decoded });
    }
  }
  return updates;
}

export function canonicalLogKey(txHash: string, logIndex: number) {
  return `${txHash.toLowerCase()}:${logIndex}`;
}

/**
 * Keeps only the updates whose canonical row is still undecoded and splits them
 * into write batches, so reanalysis does not re-issue writes for decoded rows.
 */
export function planCanonicalLogDecodeWrites(
  updates: CanonicalLogDecodeUpdate[],
  undecodedKeys: Set<string>,
  batchSize: number,
): CanonicalLogDecodeUpdate[][] {
  const pending = updates.filter((update) => undecodedKeys.has(canonicalLogKey(update.txHash, update.logIndex)));
  const batches: CanonicalLogDecodeUpdate[][] = [];
  for (let offset = 0; offset < pending.length; offset += batchSize) {
    batches.push(pending.slice(offset, offset + batchSize));
  }
  return batches;
}
