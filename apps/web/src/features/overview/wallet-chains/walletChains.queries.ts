import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/queries/apiClient";
import { queryKeys } from "@/queries/keys";
import type { WalletChainHoldings } from "@/server/live/multichain";

export function buildWalletChainsPath(walletAddress: string) {
  return `/api/wallet/chains?${new URLSearchParams({ walletAddress }).toString()}`;
}

/** No placeholder: the key only changes with the wallet, so earlier data would belong to another wallet. */
export function getWalletChainsQueryOptions(walletAddress: string | null) {
  return {
    queryKey: queryKeys.walletChains({ walletAddress: walletAddress ?? undefined }),
    queryFn: () => apiClient<WalletChainHoldings>(buildWalletChainsPath(walletAddress ?? "")),
    enabled: Boolean(walletAddress),
    staleTime: 30_000,
  };
}

export function useWalletChainsQuery(walletAddress: string | null) {
  return useQuery(getWalletChainsQueryOptions(walletAddress));
}
