import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";

/**
 * Provider-neutral contract for wallet transaction history discovery.
 *
 * The engine only depends on this interface. Replacing the data vendor
 * (for example Envio HyperSync) means writing another `HistorySource`
 * adapter and registering it in `./index.ts`; nothing else changes.
 */
export type HistorySourceRequest = {
  chainId: number;
  walletAddress: string;
  /** Opaque cursor returned by the previous page, or null for the first page. */
  cursor?: string | null;
  /** Decimal block number; only used when there is no cursor (incremental runs). */
  fromBlock?: string | null;
  /** Soft cap of transactions per page. */
  limit?: number;
};

export type HistorySourcePage = {
  /** Opaque cursor for the next page; null/undefined when history is exhausted. */
  cursor: string | null;
  result: MoralisDecodedTransaction[];
  /** Unmodified provider responses behind `result`, persisted for audit and replay. */
  rawProviderChunks?: unknown[];
  /** Vendor-specific diagnostics persisted next to the raw page. Never secrets. */
  sourceMeta?: Record<string, unknown>;
};

export type NftTransferRequest = {
  chainId: number;
  contractAddress: string;
  tokenId: string;
};

export type NftTransfer = {
  transactionHash: string;
  blockNumber: string;
  blockTimestamp: string | null;
  fromAddress: string;
  toAddress: string;
};

export type ContractLogRequest = {
  chainId: number;
  address: string;
  /** Event signatures to keep (any of them). */
  topic0s: string[];
  fromBlock: bigint;
};

export type ContractLog = {
  blockNumber: bigint;
  address: string;
  /** `topic0` first; trailing empty topics are dropped. */
  topics: string[];
  data: string;
};

export type ContractLogResult = {
  logs: ContractLog[];
  /** Last block the scan covered; the next scan starts after it. */
  scannedToBlock: bigint;
};

export type HistorySource = {
  /** Stable id persisted in `engine_v2_provider_pages.source_provider`. */
  readonly id: string;
  /** Stable id persisted in `engine_v2_provider_pages.source_endpoint`. */
  describeEndpoint(request: HistorySourceRequest): string;
  /** Deterministic hash that identifies one request (idempotent page upserts). */
  hashRequest(request: HistorySourceRequest): string;
  fetchPage(request: HistorySourceRequest): Promise<HistorySourcePage>;
  /** Full ERC-721 transfer history of one token id, oldest first (lock origin backfill). */
  findNftTransfers(request: NftTransferRequest): Promise<NftTransfer[]>;
  /** Every log of one contract from a block to the tip, or an error: never a partial answer. */
  findContractLogs(request: ContractLogRequest): Promise<ContractLogResult>;
  /** Re-reads a stored raw page (finalization works from persisted pages only). */
  parsePage(rawPage: unknown): { cursor: string | null; transactions: MoralisDecodedTransaction[]; providerRowCount: number };
};
