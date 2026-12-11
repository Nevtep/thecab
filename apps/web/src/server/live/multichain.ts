/**
 * The wallet's current positions and locks on every chain Aero supports
 * (odd/tasks/aero-fase-6-multichain.md S5, S6, S10; F6-T4).
 *
 * Each chain is read with the shared live snapshot of that chain (positions,
 * basic pool shares and locks, ~45 s cache, last good copy on failure). A chain
 * that does not answer is listed as unavailable with a reason; the other chains
 * stay visible. Values are never fabricated: an unpriced item, or a discovery that
 * may have missed items, leaves its chain total unknown, and the wallet total adds only the chains whose total is known,
 * marked partial when any chain is missing, stale or unknown.
 */
import type { Address } from "viem";

import { listSupportedChains } from "@/chains/chains";
import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { listProtocolContracts } from "@/server/protocols/registry";

import { DISCOVERY_FAILURES } from "./pending";
import { getLiveSnapshot, type LiveSnapshot, type LiveSnapshotResult } from "./snapshot";
import { toDecimalNumber, valueBasicPosition } from "./valuation";

export type ChainPositionItem = {
  chainId: number;
  kind: "concentrated" | "basic";
  protocolVersion: string;
  /** NFT manager; null for basic pool shares. Two managers of one chain can issue the same id. */
  positionManager: string | null;
  /** Position NFT id; null for basic pool shares. */
  tokenId: string | null;
  pool: string | null;
  token0: string;
  token1: string;
  custody: "wallet" | "gauge";
  inRange: boolean | null;
  valueUsd: number | null;
};

export type ChainLockItem = {
  chainId: number;
  protocolVersion: string;
  tokenId: string;
  lockedAmount: number | null;
  isPermanent: boolean | null;
  endTimestamp: string | null;
  relayName: string | null;
  valueUsd: number | null;
};

export type ChainHoldings = {
  chainId: number;
  chainName: string;
  /** `stale`: the chain did not answer and these are its last good values, `ageSeconds` old. */
  status: "live" | "stale" | "unavailable";
  ageSeconds: number | null;
  /** When the values shown were read; null when the chain is unavailable. */
  capturedAt: string | null;
  coverage: "full" | "partial" | "unavailable";
  reasonCodes: string[];
  positions: ChainPositionItem[];
  locks: ChainLockItem[];
  /** Positions plus locks; null when any item is unpriced or the chain is unavailable. */
  valueUsd: number | null;
};

export type WalletChainHoldings = {
  walletAddress: string;
  chains: ChainHoldings[];
  totals: {
    /** Sum of the chains whose total is known. */
    valueUsd: number | null;
    coverage: "full" | "partial";
    unavailableChainIds: number[];
  };
};

type Deps = {
  getSnapshot?: (input: { chainId: number; walletAddress: string }) => Promise<LiveSnapshotResult>;
};

function lockValue(snapshot: LiveSnapshot, lock: LiveSnapshot["locks"][number]) {
  const token = listProtocolContracts({ chainId: snapshot.chainId, role: "aero_token" })
    .find((entry) => entry.protocolVersion === lock.protocolVersion)?.address.toLowerCase();
  const info = token ? snapshot.tokenInfo?.[token] : undefined;
  if (lock.lockedAmountRaw === null || !info || info.decimals === null) return { amount: null, valueUsd: null };
  const amount = toDecimalNumber(BigInt(lock.lockedAmountRaw), info.decimals);
  return { amount, valueUsd: info.price ? amount * info.price.usd : null };
}

function holdingsOf(chainId: number, chainName: string, result: LiveSnapshotResult): ChainHoldings {
  if (result.status === "unavailable") {
    return {
      chainId, chainName, status: "unavailable", ageSeconds: null, capturedAt: null, coverage: "unavailable",
      reasonCodes: ["chain_unavailable"], positions: [], locks: [], valueUsd: null,
    };
  }
  const { snapshot } = result;
  const positions: ChainPositionItem[] = [
    ...snapshot.positions.filter((position) => !position.closed).map((position) => ({
      chainId,
      kind: "concentrated" as const,
      protocolVersion: position.protocolVersion,
      positionManager: position.positionManager,
      tokenId: position.tokenId,
      pool: position.pool,
      token0: position.token0,
      token1: position.token1,
      custody: position.custody,
      inRange: position.inRange,
      valueUsd: position.valuation.principalUsd,
    })),
    ...(snapshot.basicPositions ?? []).map((position) => ({
      chainId,
      kind: "basic" as const,
      protocolVersion: "aero",
      positionManager: null,
      tokenId: null,
      pool: position.pool,
      token0: position.token0,
      token1: position.token1,
      custody: BigInt(position.stakedSharesRaw) > 0n ? "gauge" as const : "wallet" as const,
      inRange: null,
      valueUsd: valueBasicPosition(position as { token0: Address; token1: Address; amount0Raw: string; amount1Raw: string }, snapshot.tokenInfo ?? {}),
    })),
  ];
  // A managed escrow pools other wallets' stakes: it is not the wallet's own lock (BUG-EV2-002/004).
  const locks: ChainLockItem[] = snapshot.locks.filter((lock) => lock.state !== "managed").map((lock) => {
    const { amount, valueUsd } = lockValue(snapshot, lock);
    return {
      chainId,
      protocolVersion: lock.protocolVersion,
      tokenId: lock.tokenId,
      lockedAmount: amount,
      isPermanent: lock.isPermanent,
      endTimestamp: lock.endTimestamp,
      relayName: lock.relay?.name ?? null,
      valueUsd,
    };
  });
  const values = [...positions, ...locks].map((item) => item.valueUsd);
  const stale = result.status === "stale";
  // A position or lock may be missing altogether: the items found stay listed, the total is unknown.
  const discoveryIncomplete = snapshot.reasonCodes.some((code) => DISCOVERY_FAILURES.some((prefix) => code.startsWith(prefix)));
  return {
    chainId,
    chainName,
    status: stale ? "stale" : "live",
    ageSeconds: result.ageSeconds,
    capturedAt: snapshot.capturedAt,
    coverage: snapshot.coverage === "full" && !stale ? "full" : "partial",
    reasonCodes: [...new Set([...snapshot.reasonCodes, ...(stale ? ["chain_stale"] : [])])].sort(),
    positions,
    locks,
    valueUsd: discoveryIncomplete || values.some((value) => value === null) ? null : Number(sumUsd(values.map((value) => value ?? 0))),
  };
}

export async function getWalletChainHoldings(input: { walletAddress: string }, deps: Deps = {}): Promise<WalletChainHoldings> {
  const read = deps.getSnapshot ?? getLiveSnapshot;
  const chains = await Promise.all(listSupportedChains().map(async (chain) => {
    const result = await read({ chainId: chain.chainId, walletAddress: input.walletAddress })
      .catch((): LiveSnapshotResult => ({ status: "unavailable", error: "live_read_failed" }));
    return holdingsOf(chain.chainId, chain.name, result);
  }));
  const known = chains.filter((chain) => chain.valueUsd !== null);
  return {
    walletAddress: input.walletAddress.toLowerCase(),
    chains,
    totals: {
      valueUsd: known.length > 0 ? Number(sumUsd(known.map((chain) => chain.valueUsd ?? 0))) : null,
      coverage: chains.every((chain) => chain.coverage === "full" && chain.valueUsd !== null) ? "full" : "partial",
      unavailableChainIds: chains.filter((chain) => chain.status === "unavailable").map((chain) => chain.chainId),
    },
  };
}
