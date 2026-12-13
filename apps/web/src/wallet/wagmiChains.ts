import type { Chain } from "viem";
import { arbitrum, base, ink, mainnet, optimism } from "viem/chains";

import { listRebalanceChains } from "@/chains/rebalance";

/** viem definitions of the chains The Cab lists; a chain without one cannot be signed on yet. */
const VIEM_CHAINS: readonly Chain[] = [base, optimism, mainnet, arbitrum, ink];

/**
 * Chains the wallet connection offers: Base, where sign-in happens, plus every listed chain with a viem
 * definition. Adding a chain to the rebalance list adds it here (fase 8, F8-T6).
 */
export function wagmiChainsFor(chainIds: number[]): [Chain, ...Chain[]] {
  const wanted = new Set([base.id, ...chainIds]);
  const chains = VIEM_CHAINS.filter((chain) => wanted.has(chain.id));
  return [base, ...chains.filter((chain) => chain.id !== base.id)];
}

export const walletChains = wagmiChainsFor(listRebalanceChains().map((chain) => chain.chainId));
