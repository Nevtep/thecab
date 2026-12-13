import { getRebalanceChain } from "@/chains/rebalance";

import type { RebalancePositionRef } from "./rebalance.queries";

/**
 * The position a "Rebalance" button opens, or null: an NFT of the position manager the chain's rebalance
 * contracts work with (fase 8). Positions of other managers or chains do not get the button.
 */
export function rebalanceTarget(input: {
  chainId: number;
  walletAddress: string;
  tokenId: string | null;
  positionContractAddress: string | null;
}): RebalancePositionRef | null {
  const chain = getRebalanceChain(input.chainId);
  if (!chain || !input.tokenId || !input.positionContractAddress) return null;
  if (input.positionContractAddress.toLowerCase() !== chain.positionManager.toLowerCase()) return null;
  return { chainId: input.chainId, walletAddress: input.walletAddress.toLowerCase(), tokenId: input.tokenId };
}

/** Concentrated deposits are identified as `chainId:positionManager:tokenId`; only open or staked ones qualify. */
export function depositRebalanceTarget(input: { depositId: string; walletAddress: string; status: string }): RebalancePositionRef | null {
  if (input.status !== "open" && input.status !== "staked") return null;
  const match = /^(\d+):(0x[0-9a-fA-F]{40}):(\d+)$/.exec(input.depositId);
  if (!match) return null;
  return rebalanceTarget({ chainId: Number(match[1]), walletAddress: input.walletAddress, tokenId: match[3], positionContractAddress: match[2] });
}
