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
  /** Vendor-specific diagnostics persisted next to the raw page. Never secrets. */
  sourceMeta?: Record<string, unknown>;
};

export type HistorySource = {
  /** Stable id persisted in `engine_v2_provider_pages.source_provider`. */
  readonly id: string;
  /** Stable id persisted in `engine_v2_provider_pages.source_endpoint`. */
  describeEndpoint(request: HistorySourceRequest): string;
  /** Deterministic hash that identifies one request (idempotent page upserts). */
  hashRequest(request: HistorySourceRequest): string;
  fetchPage(request: HistorySourceRequest): Promise<HistorySourcePage>;
  /** Re-reads a stored raw page (finalization works from persisted pages only). */
  parsePage(rawPage: unknown): { cursor: string | null; transactions: MoralisDecodedTransaction[]; providerRowCount: number };
};
