import type {
  MoralisDecodedLog,
  MoralisDecodedTransaction,
  MoralisInternalTransaction,
} from "@/server/analysis/decoded-history";

/** Pure mapping from raw chain data to the engine's transaction shape. No I/O. */

export const ERC_TRANSFER_TOPIC0 = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const ERC20_APPROVAL_TOPIC0 = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";

export type RawChainTransaction = {
  hash: string;
  blockNumber: bigint;
  transactionIndex: bigint;
  from: string | null;
  to: string | null;
  value: bigint;
  gas: bigint | null;
  gasPrice: bigint | null;
  effectiveGasPrice: bigint | null;
  /** OP-stack L1 data fee in wei, when the vendor exposes it. */
  l1Fee?: bigint | null;
  gasUsed: bigint | null;
  nonce: bigint | null;
  input: string | null;
  status: bigint | null;
  blockHash: string | null;
  blockTimestamp: bigint | null;
};

export type RawChainLog = {
  transactionHash: string;
  logIndex: bigint;
  address: string | null;
  data: string | null;
  topics: Array<string | null>;
};

export type RawInternalTransfer = {
  transactionHash: string;
  from: string | null;
  to: string | null;
  /** Exact wei amount (never a float). */
  value: bigint;
};

export function parseQuantity(value: unknown): bigint | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return Number.isFinite(value) ? BigInt(Math.trunc(value)) : null;
  if (typeof value === "string") {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

function lowerOrNull(value: string | null | undefined) {
  return value ? value.toLowerCase() : null;
}

function topicToAddress(topic: string | null | undefined) {
  if (!topic || topic.length < 42) return null;
  return `0x${topic.slice(-40)}`;
}

function formatEthFromWei(wei: bigint) {
  const base = 10n ** 18n;
  const whole = wei / base;
  const fraction = (wei % base).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/**
 * Transfer/Approval hints are derived only from the standard topic0 and topic
 * layout (ERC-20: 3 topics, ERC-721: 4 topics). Any other log is left without a
 * decoded event, so the engine's own ABI decoding remains the single authority.
 */
function decodeStandardEvent(log: RawChainLog): MoralisDecodedLog["decoded_event"] {
  const [topic0, topic1, topic2, topic3] = log.topics;
  const data = log.data ?? "0x";
  if (topic0 === ERC_TRANSFER_TOPIC0 && topic1 && topic2) {
    const from = topicToAddress(topic1);
    const to = topicToAddress(topic2);
    if (topic3) {
      return {
        label: "Transfer",
        signature: "Transfer(address,address,uint256)",
        type: "event",
        params: [
          { name: "from", value: from, type: "address" },
          { name: "to", value: to, type: "address" },
          { name: "tokenId", value: BigInt(topic3).toString(), type: "uint256" },
        ],
      };
    }
    if (data.length >= 66) {
      return {
        label: "Transfer",
        signature: "Transfer(address,address,uint256)",
        type: "event",
        params: [
          { name: "from", value: from, type: "address" },
          { name: "to", value: to, type: "address" },
          { name: "amount", value: BigInt(data.slice(0, 66)).toString(), type: "uint256" },
        ],
      };
    }
  }
  if (topic0 === ERC20_APPROVAL_TOPIC0 && topic1 && topic2 && !topic3 && data.length >= 66) {
    return {
      label: "Approval",
      signature: "Approval(address,address,uint256)",
      type: "event",
      params: [
        { name: "owner", value: topicToAddress(topic1), type: "address" },
        { name: "spender", value: topicToAddress(topic2), type: "address" },
        { name: "amount", value: BigInt(data.slice(0, 66)).toString(), type: "uint256" },
      ],
    };
  }
  return null;
}

export function normalizeLog(log: RawChainLog): MoralisDecodedLog {
  const [topic0, topic1, topic2, topic3] = log.topics;
  return {
    log_index: log.logIndex.toString(),
    address: lowerOrNull(log.address),
    data: log.data ?? "0x",
    topic0: topic0 ?? null,
    topic1: topic1 ?? null,
    topic2: topic2 ?? null,
    topic3: topic3 ?? null,
    decoded_event: decodeStandardEvent(log),
  };
}

export function normalizeInternalTransfer(transfer: RawInternalTransfer): MoralisInternalTransaction {
  return {
    type: null,
    from: lowerOrNull(transfer.from),
    to: lowerOrNull(transfer.to),
    value: transfer.value.toString(),
  };
}

export function normalizeTransaction(input: {
  tx: RawChainTransaction;
  logs: RawChainLog[];
  internalTransfers: RawInternalTransfer[];
}): MoralisDecodedTransaction {
  const { tx } = input;
  const feePrice = tx.effectiveGasPrice ?? tx.gasPrice;
  return {
    hash: tx.hash.toLowerCase(),
    nonce: tx.nonce?.toString() ?? null,
    transaction_index: tx.transactionIndex.toString(),
    from_address: lowerOrNull(tx.from),
    to_address: lowerOrNull(tx.to),
    value: tx.value.toString(),
    gas: tx.gas?.toString() ?? null,
    gas_price: tx.gasPrice?.toString() ?? null,
    input: tx.input ?? "0x",
    receipt_status: tx.status?.toString() ?? null,
    receipt_gas_used: tx.gasUsed?.toString() ?? null,
    block_timestamp: tx.blockTimestamp === null ? null : new Date(Number(tx.blockTimestamp) * 1000).toISOString(),
    block_number: tx.blockNumber.toString(),
    block_hash: tx.blockHash,
    transaction_fee: tx.gasUsed !== null && feePrice !== null ? formatEthFromWei(tx.gasUsed * feePrice + (tx.l1Fee ?? 0n)) : null,
    logs: [...input.logs].sort((a, b) => (a.logIndex < b.logIndex ? -1 : a.logIndex > b.logIndex ? 1 : 0)).map(normalizeLog),
    internal_transactions: input.internalTransfers.map(normalizeInternalTransfer),
    decoded_call: null,
  };
}
