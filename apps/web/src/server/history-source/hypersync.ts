import { createHash } from "node:crypto";

import { getSupportedChain } from "@/chains/chains";

import { decodedTransactionsFromPagePayload } from "@/server/analysis/decoded-history";
import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";

import {
  normalizeTransaction,
  parseQuantity,
  type RawChainLog,
  type RawChainTransaction,
  type RawInternalTransfer,
} from "./normalize";
import { ERC_TRANSFER_TOPIC0 } from "./normalize";
import type {
  ContractLog, ContractLogRequest, ContractLogResult, HistorySource, HistorySourcePage, HistorySourceRequest, NftTransfer,
  NftTransferRequest,
} from "./types";

export const HYPERSYNC_SOURCE_ID = "hypersync";
export const HISTORY_PAGE_LIMIT = 100;

/** The HyperSync endpoint of a supported chain (chain configuration, F6-T1); none for any other chain. */
const hyperSyncHost = (chainId: number) => getSupportedChain(chainId)?.hypersyncUrl;
const MAX_REQUESTS_PER_PAGE = 8;
const MAX_ATTEMPTS = 5;
const HASH_LOOKUP_BATCH = 100;
/** Safety cap only: the by-hash scan must cover the whole page range (next_block always advances). */
const MAX_HASH_LOOKUP_REQUESTS = 500;
/** Safety cap only, as above: a contract scan must reach the tip. */
const MAX_CONTRACT_LOG_REQUESTS = 500;
const CONTRACT_LOG_TIMEOUT_MS = 30_000;

type HyperSyncChunk = {
  blocks?: Array<Record<string, unknown>>;
  transactions?: Array<Record<string, unknown>>;
  logs?: Array<Record<string, unknown>>;
};

type HyperSyncResponse = {
  data?: HyperSyncChunk[];
  archive_height?: number;
  next_block?: number;
};

export type InternalTransferLoader = (input: {
  chainId: number;
  walletAddress: string;
  fromBlock: bigint;
  toBlock: bigint;
}) => Promise<RawInternalTransfer[]>;

export type HyperSyncHistorySourceOptions = {
  token: string;
  fetchImpl?: typeof fetch;
  loadInternalTransfers?: InternalTransferLoader;
  sleep?: (ms: number) => Promise<void>;
  /** Limit per contract log request: the catalog sync holds a shared lock while it reads. */
  contractLogTimeoutMs?: number;
};

export class HistorySourceError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "HistorySourceError";
  }
}

export function buildHyperSyncQuery(input: { walletAddress: string; fromBlock: bigint }) {
  const wallet = input.walletAddress.toLowerCase();
  const walletTopic = `0x${"0".repeat(24)}${wallet.slice(2)}`;
  return {
    from_block: Number(input.fromBlock),
    // A transaction belongs to the wallet's history when the wallet sends or
    // receives it, or when one of its ERC-20/ERC-721 `Transfer` logs moves an
    // asset from or to the wallet (for example tokens sent by another address,
    // where the transaction goes to the token contract). JoinAll then returns
    // every log of the matched transactions for classification.
    join_mode: "JoinAll",
    transactions: [{ from: [wallet] }, { to: [wallet] }],
    logs: [
      { topics: [[ERC_TRANSFER_TOPIC0], [walletTopic]] },
      { topics: [[ERC_TRANSFER_TOPIC0], [], [walletTopic]] },
    ],
    field_selection: {
      block: ["number", "hash", "timestamp"],
      transaction: [
        "block_number", "transaction_index", "hash", "from", "to", "value", "gas", "gas_price",
        "effective_gas_price", "gas_used", "nonce", "input", "status", "l1_fee",
      ],
      log: ["block_number", "log_index", "transaction_hash", "address", "data", "topic0", "topic1", "topic2", "topic3"],
    },
  };
}

/** Fetches specific transactions (and, via JoinAll, all their logs) by hash. */
export function buildTransactionsByHashQuery(input: { hashes: string[]; fromBlock: bigint; toBlock: bigint }) {
  const base = buildHyperSyncQuery({ walletAddress: "0x0000000000000000000000000000000000000000", fromBlock: input.fromBlock });
  return {
    ...base,
    to_block: Number(input.toBlock) + 1,
    transactions: [{ hash: input.hashes.map((hash) => hash.toLowerCase()) }],
    logs: [],
  };
}

export function buildNftTransferQuery(input: { contractAddress: string; tokenIdTopic: string; fromBlock: bigint }) {
  return {
    from_block: Number(input.fromBlock),
    logs: [{ address: [input.contractAddress.toLowerCase()], topics: [[ERC_TRANSFER_TOPIC0], [], [], [input.tokenIdTopic]] }],
    field_selection: {
      block: ["number", "timestamp"],
      log: ["block_number", "transaction_hash", "topic1", "topic2"],
    },
  };
}

export function buildContractLogsQuery(input: { address: string; topic0s: string[]; fromBlock: bigint }) {
  return {
    from_block: Number(input.fromBlock),
    logs: [{ address: [input.address.toLowerCase()], topics: [input.topic0s] }],
    field_selection: {
      log: ["block_number", "log_index", "transaction_hash", "address", "data", "topic0", "topic1", "topic2", "topic3"],
    },
  };
}

function toContractLog(row: Record<string, unknown>): ContractLog {
  const blockNumber = parseQuantity(row.block_number);
  const address = str(row.address);
  const topic0 = str(row.topic0);
  if (blockNumber === null || !address || !topic0) throw new Error(`HYPERSYNC_MALFORMED_LOG:${str(row.transaction_hash) ?? "unknown"}`);
  const rest = [str(row.topic1), str(row.topic2), str(row.topic3)];
  const end = rest.indexOf(null);
  return {
    blockNumber,
    address: address.toLowerCase(),
    topics: [topic0, ...rest.slice(0, end === -1 ? rest.length : end) as string[]],
    data: str(row.data) ?? "0x",
  };
}

export function assembleNftTransfers(chunks: HyperSyncChunk[]): NftTransfer[] {
  const timestamps = new Map<string, bigint | null>();
  for (const chunk of chunks) {
    for (const block of chunk.blocks ?? []) {
      const number = parseQuantity(block.number);
      if (number !== null) timestamps.set(number.toString(), parseQuantity(block.timestamp));
    }
  }
  const transfers: NftTransfer[] = [];
  for (const chunk of chunks) {
    for (const log of chunk.logs ?? []) {
      const blockNumber = parseQuantity(log.block_number);
      const transactionHash = str(log.transaction_hash);
      const topic1 = str(log.topic1);
      const topic2 = str(log.topic2);
      if (blockNumber === null || !transactionHash || !topic1 || !topic2) continue;
      const timestamp = timestamps.get(blockNumber.toString()) ?? null;
      transfers.push({
        transactionHash: transactionHash.toLowerCase(),
        blockNumber: blockNumber.toString(),
        blockTimestamp: timestamp === null ? null : new Date(Number(timestamp) * 1000).toISOString(),
        fromAddress: `0x${topic1.slice(-40)}`.toLowerCase(),
        toAddress: `0x${topic2.slice(-40)}`.toLowerCase(),
      });
    }
  }
  return transfers;
}

function str(value: unknown) {
  return typeof value === "string" ? value : null;
}

// A row missing required identity or value fields is rejected, never skipped:
// collection would otherwise advance past history it never recorded.
function toRawTransaction(row: Record<string, unknown>, blocks: Map<string, { hash: string | null; timestamp: bigint | null }>): RawChainTransaction {
  const hash = str(row.hash);
  const blockNumber = parseQuantity(row.block_number);
  const transactionIndex = parseQuantity(row.transaction_index);
  const value = parseQuantity(row.value);
  if (!hash || blockNumber === null || transactionIndex === null || value === null) {
    throw new Error(`HYPERSYNC_MALFORMED_TRANSACTION:${hash ?? "unknown"}`);
  }
  const block = blocks.get(blockNumber.toString());
  return {
    hash,
    blockNumber,
    transactionIndex,
    from: str(row.from),
    to: str(row.to),
    value,
    gas: parseQuantity(row.gas),
    gasPrice: parseQuantity(row.gas_price),
    effectiveGasPrice: parseQuantity(row.effective_gas_price),
    l1Fee: parseQuantity(row.l1_fee),
    gasUsed: parseQuantity(row.gas_used),
    nonce: parseQuantity(row.nonce),
    input: str(row.input),
    status: parseQuantity(row.status),
    blockHash: block?.hash ?? null,
    blockTimestamp: block?.timestamp ?? null,
  };
}

function toRawLog(row: Record<string, unknown>): RawChainLog {
  const transactionHash = str(row.transaction_hash);
  const logIndex = parseQuantity(row.log_index);
  if (!transactionHash || logIndex === null) {
    throw new Error(`HYPERSYNC_MALFORMED_LOG:${transactionHash ?? "unknown"}`);
  }
  return {
    transactionHash,
    logIndex,
    address: str(row.address),
    data: str(row.data),
    topics: [str(row.topic0), str(row.topic1), str(row.topic2), str(row.topic3)],
  };
}

/** Pure assembly of one HyperSync response batch into normalized transactions. */
export function assembleTransactions(input: {
  chunks: HyperSyncChunk[];
  internalTransfers?: RawInternalTransfer[];
}): MoralisDecodedTransaction[] {
  const blocks = new Map<string, { hash: string | null; timestamp: bigint | null }>();
  for (const chunk of input.chunks) {
    for (const block of chunk.blocks ?? []) {
      const number = parseQuantity(block.number);
      if (number === null) continue;
      blocks.set(number.toString(), { hash: str(block.hash), timestamp: parseQuantity(block.timestamp) });
    }
  }

  const txs = new Map<string, RawChainTransaction>();
  for (const chunk of input.chunks) {
    for (const row of chunk.transactions ?? []) {
      const tx = toRawTransaction(row, blocks);
      txs.set(tx.hash.toLowerCase(), tx);
    }
  }

  const logsByTx = new Map<string, RawChainLog[]>();
  for (const chunk of input.chunks) {
    for (const row of chunk.logs ?? []) {
      const log = toRawLog(row);
      const key = log.transactionHash.toLowerCase();
      const bucket = logsByTx.get(key) ?? [];
      bucket.push(log);
      logsByTx.set(key, bucket);
    }
  }

  const internalByTx = new Map<string, RawInternalTransfer[]>();
  for (const transfer of input.internalTransfers ?? []) {
    const key = transfer.transactionHash.toLowerCase();
    const bucket = internalByTx.get(key) ?? [];
    bucket.push(transfer);
    internalByTx.set(key, bucket);
  }

  return [...txs.values()]
    .sort((a, b) => (a.blockNumber === b.blockNumber
      ? Number(a.transactionIndex - b.transactionIndex)
      : a.blockNumber < b.blockNumber ? -1 : 1))
    .map((tx) => normalizeTransaction({
      tx,
      logs: logsByTx.get(tx.hash.toLowerCase()) ?? [],
      internalTransfers: internalByTx.get(tx.hash.toLowerCase()) ?? [],
    }));
}

/** Vendor-neutral: stored pages are always `{ cursor, result: transactions[] }`. */
export function parseStoredHistoryPage(rawPage: unknown) {
  const transactions = decodedTransactionsFromPagePayload(rawPage);
  const cursor = rawPage && typeof rawPage === "object" && "cursor" in rawPage
    ? ((rawPage as { cursor?: string | null }).cursor ?? null)
    : null;
  return { cursor, transactions, providerRowCount: transactions.length };
}

/** The error code or name only: a message could carry request details. */
function networkCause(error: unknown) {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  if (typeof cause?.code === "string") return cause.code;
  return error instanceof Error ? error.name : "unknown error";
}

export function createHyperSyncHistorySource(options: HyperSyncHistorySourceOptions): HistorySource {
  const doFetch = options.fetchImpl ?? fetch;
  const contractLogTimeoutMs = options.contractLogTimeoutMs ?? CONTRACT_LOG_TIMEOUT_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function post(host: string, body: unknown, signal?: AbortSignal): Promise<HyperSyncResponse> {
    for (let attempt = 1; ; attempt += 1) {
      const backoffMs = Math.min(500 * 2 ** attempt, 8000);
      let response: Response;
      try {
        response = await doFetch(`${host}/query`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${options.token}` },
          body: JSON.stringify(body),
          signal,
        });
        if (response.ok) return (await response.json()) as HyperSyncResponse;
      } catch (error) {
        // An abort is the caller's own timeout, not a network failure.
        if (signal?.aborted) throw error;
        if (attempt >= MAX_ATTEMPTS) {
          throw new HistorySourceError(`HyperSync request to ${host} failed: ${networkCause(error)}`);
        }
        await sleep(backoffMs);
        continue;
      }
      const retryable = response.status === 429 || response.status === 503 || response.status >= 500;
      if (!retryable || attempt >= MAX_ATTEMPTS) {
        // Never echo the response body: it can contain request echo or credentials.
        throw new HistorySourceError(`HyperSync request failed with status ${response.status}`, response.status);
      }
      const resetSeconds = Number(response.headers.get("x-ratelimit-reset"));
      const waitMs = response.status === 429 && Number.isFinite(resetSeconds) && resetSeconds > 0
        ? Math.min(resetSeconds, 30) * 1000
        : backoffMs;
      await sleep(waitMs);
    }
  }

  return {
    id: HYPERSYNC_SOURCE_ID,

    describeEndpoint(request) {
      return `${hyperSyncHost(request.chainId) ?? "hypersync"}/query#wallet=${request.walletAddress.toLowerCase()}`;
    },

    hashRequest(request) {
      return createHash("sha256")
        .update(JSON.stringify({
          source: HYPERSYNC_SOURCE_ID,
          chainId: request.chainId,
          walletAddress: request.walletAddress.toLowerCase(),
          cursor: request.cursor ?? null,
          fromBlock: request.fromBlock ?? null,
          limit: request.limit ?? HISTORY_PAGE_LIMIT,
        }))
        .digest("hex");
    },

    async fetchPage(request: HistorySourceRequest): Promise<HistorySourcePage> {
      const host = hyperSyncHost(request.chainId);
      if (!host) throw new HistorySourceError(`HyperSync has no endpoint configured for chain ${request.chainId}`);

      const startBlock = BigInt(request.cursor ?? request.fromBlock ?? "0");
      const limit = request.limit ?? HISTORY_PAGE_LIMIT;
      const chunks: HyperSyncChunk[] = [];
      let cursorBlock = startBlock;
      let archiveHeight: number | null = null;
      let reachedTip = false;
      let txCount = 0;

      for (let i = 0; i < MAX_REQUESTS_PER_PAGE && txCount < limit; i += 1) {
        const response = await post(host, buildHyperSyncQuery({ walletAddress: request.walletAddress, fromBlock: cursorBlock }));
        for (const chunk of response.data ?? []) {
          chunks.push(chunk);
          txCount += chunk.transactions?.length ?? 0;
        }
        archiveHeight = response.archive_height ?? archiveHeight;
        const next = BigInt(response.next_block ?? 0);
        if (next <= cursorBlock) {
          throw new HistorySourceError("HyperSync did not advance next_block; refusing to loop");
        }
        cursorBlock = next;
        if (archiveHeight !== null && cursorBlock > BigInt(archiveHeight)) {
          reachedTip = true;
          break;
        }
      }

      const internalTransfers = options.loadInternalTransfers && cursorBlock > startBlock
        ? await options.loadInternalTransfers({
          chainId: request.chainId,
          walletAddress: request.walletAddress,
          fromBlock: startBlock,
          toBlock: cursorBlock - 1n,
        })
        : [];

      // Another address can call a contract that pays this wallet: the transaction
      // is not matched by the from/to wallet filter, so fetch its evidence by hash
      // instead of silently dropping the internal transfer.
      const knownHashes = new Set(
        chunks.flatMap((chunk) => (chunk.transactions ?? []).map((row) => str(row.hash)?.toLowerCase() ?? "")),
      );
      const missingHashes = [...new Set(internalTransfers.map((transfer) => transfer.transactionHash.toLowerCase()))]
        .filter((hash) => !knownHashes.has(hash));
      for (let offset = 0; offset < missingHashes.length; offset += HASH_LOOKUP_BATCH) {
        const hashes = missingHashes.slice(offset, offset + HASH_LOOKUP_BATCH);
        let lookupBlock = startBlock;
        for (let i = 0; i < MAX_HASH_LOOKUP_REQUESTS; i += 1) {
          const response = await post(host, buildTransactionsByHashQuery({ hashes, fromBlock: lookupBlock, toBlock: cursorBlock - 1n }));
          chunks.push(...(response.data ?? []));
          const next = BigInt(response.next_block ?? 0);
          if (next <= lookupBlock) throw new HistorySourceError("HyperSync did not advance next_block; refusing to loop");
          lookupBlock = next;
          if (lookupBlock >= cursorBlock) break;
        }
        const returned = new Set(
          chunks.flatMap((chunk) => (chunk.transactions ?? []).map((row) => str(row.hash)?.toLowerCase() ?? "")),
        );
        const missing = hashes.filter((hash) => !returned.has(hash));
        if (missing.length > 0) {
          throw new HistorySourceError(`HyperSync by-hash scan did not return ${missing.length} transaction(s) with internal transfers`);
        }
      }

      return {
        cursor: reachedTip ? null : cursorBlock.toString(),
        result: assembleTransactions({ chunks, internalTransfers }),
        // The normalized result drops fields (effective gas price, L1 fee, raw logs);
        // keep the provider chunks so the calculation can be audited or replayed.
        rawProviderChunks: chunks,
        sourceMeta: {
          provider: HYPERSYNC_SOURCE_ID,
          fromBlock: startBlock.toString(),
          nextBlock: cursorBlock.toString(),
          archiveHeight,
          internalTransfers: options.loadInternalTransfers ? "alchemy_getAssetTransfers" : "not_collected",
        },
      };
    },

    parsePage: parseStoredHistoryPage,

    async findContractLogs(request: ContractLogRequest): Promise<ContractLogResult> {
      const host = hyperSyncHost(request.chainId);
      if (!host) throw new HistorySourceError(`HyperSync has no endpoint configured for chain ${request.chainId}`);
      const logs: ContractLog[] = [];
      let cursorBlock = request.fromBlock;
      for (let i = 0; i < MAX_CONTRACT_LOG_REQUESTS; i += 1) {
        // One limit for the request, its retries and reading the answer.
        const signal = AbortSignal.timeout(contractLogTimeoutMs);
        const response = await post(host, buildContractLogsQuery({ ...request, fromBlock: cursorBlock }), signal)
          .catch((error: unknown) => {
            if (!signal.aborted) throw error;
            throw new HistorySourceError(`HyperSync contract log request timed out after ${contractLogTimeoutMs} ms`);
          });
        for (const chunk of response.data ?? []) logs.push(...(chunk.logs ?? []).map(toContractLog));
        const next = BigInt(response.next_block ?? 0);
        if (next <= cursorBlock) throw new HistorySourceError("HyperSync did not advance next_block; refusing to loop");
        cursorBlock = next;
        if (response.archive_height !== undefined && cursorBlock > BigInt(response.archive_height)) {
          return { logs, scannedToBlock: cursorBlock - 1n };
        }
      }
      throw new HistorySourceError("HyperSync contract log scan stopped before reaching the archive tip");
    },

    async findNftTransfers(request: NftTransferRequest): Promise<NftTransfer[]> {
      const host = hyperSyncHost(request.chainId);
      if (!host) throw new HistorySourceError(`HyperSync has no endpoint configured for chain ${request.chainId}`);
      const tokenIdTopic = `0x${BigInt(request.tokenId).toString(16).padStart(64, "0")}`;
      const transfers: NftTransfer[] = [];
      let cursorBlock = 0n;
      let reachedTip = false;
      for (let i = 0; i < 200; i += 1) {
        const response = await post(host, buildNftTransferQuery({
          contractAddress: request.contractAddress,
          tokenIdTopic,
          fromBlock: cursorBlock,
        }));
        transfers.push(...assembleNftTransfers(response.data ?? []));
        const next = BigInt(response.next_block ?? 0);
        if (next <= cursorBlock) throw new HistorySourceError("HyperSync did not advance next_block; refusing to loop");
        cursorBlock = next;
        if (response.archive_height !== undefined && cursorBlock > BigInt(response.archive_height)) {
          reachedTip = true;
          break;
        }
      }
      // The contract is full history: a scan that stops before the tip is an error, not a partial answer.
      if (!reachedTip) throw new HistorySourceError("HyperSync NFT transfer scan stopped before reaching the archive tip");
      return transfers.sort((a, b) => (BigInt(a.blockNumber) < BigInt(b.blockNumber) ? -1 : BigInt(a.blockNumber) > BigInt(b.blockNumber) ? 1 : 0));
    },
  };
}
