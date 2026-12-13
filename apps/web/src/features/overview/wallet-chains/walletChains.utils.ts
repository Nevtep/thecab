import type { ChainHoldings } from "@/server/live/multichain";

export type WalletChainRow = {
  chainId: number;
  chainName: string;
  status: ChainHoldings["status"];
  /** Coverage badge state of the chain. */
  coverage: "full" | "partial" | "unknown";
  ageSeconds: number | null;
  capturedAt: string | null;
  valueUsd: number | null;
  reasonCodes: string[];
  items: Array<{
    key: string;
    kind: "concentrated" | "basic" | "lock";
    tokenId: string | null;
    custody: "wallet" | "gauge" | null;
    valueUsd: number | null;
  }>;
};

/**
 * One row per supported chain, in configuration order. An unavailable chain keeps its row,
 * so the screen shows it as not answering instead of hiding it (F6-T4).
 */
export function toWalletChainRows(chains: ChainHoldings[]): WalletChainRow[] {
  return chains.map((chain) => ({
    chainId: chain.chainId,
    chainName: chain.chainName,
    status: chain.status,
    coverage: chain.coverage === "unavailable" ? "unknown" : chain.coverage,
    ageSeconds: chain.ageSeconds,
    capturedAt: chain.capturedAt,
    valueUsd: chain.valueUsd,
    reasonCodes: chain.reasonCodes,
    items: [
      ...chain.positions.map((position, index) => ({
        key: `${chain.chainId}:${position.kind}:${position.positionManager ?? position.pool ?? index}:${position.tokenId ?? ""}`,
        kind: position.kind,
        tokenId: position.tokenId,
        custody: position.custody,
        valueUsd: position.valueUsd,
      })),
      ...chain.locks.map((lock) => ({
        key: `${chain.chainId}:lock:${lock.protocolVersion}:${lock.tokenId}`,
        kind: "lock" as const,
        tokenId: lock.tokenId,
        custody: null,
        valueUsd: lock.valueUsd,
      })),
    ],
  }));
}
