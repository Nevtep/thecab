import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/queries/apiClient";
import { queryKeys } from "@/queries/keys";
import type { WalletChainHoldings } from "@/server/live/multichain";

export function buildWalletChainsPath(walletAddress: string) {
  return `/api/wallet/chains?${new URLSearchParams({ walletAddress }).toString()}`;
}

export function useWalletChainsQuery(walletAddress: string | null) {
  return useQuery({
    queryKey: queryKeys.walletChains({ walletAddress: walletAddress ?? undefined }),
    queryFn: () => apiClient<WalletChainHoldings>(buildWalletChainsPath(walletAddress ?? "")),
    enabled: Boolean(walletAddress),
    placeholderData: (previousData) => previousData,
    staleTime: 30_000,
  });
}
