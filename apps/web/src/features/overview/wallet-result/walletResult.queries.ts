import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { OverviewRange } from "@/features/overview/overview.types";
import { apiClient } from "@/queries/apiClient";
import { queryKeys } from "@/queries/keys";
import type { WalletResultResponse } from "@/server/overview/wallet-result/wallet-result.service";

export type WalletResultQueryInput = { walletAddress: string; chainId: number; range: OverviewRange };

export function buildWalletResultPath({ walletAddress, chainId, range }: WalletResultQueryInput) {
  const searchParams = new URLSearchParams({ walletAddress, chainId: String(chainId), range });
  return `/api/wallet/overview/wallet-result?${searchParams.toString()}`;
}

/** Current quantities and the AERO price come from the live read, so it refreshes like it (~45 s). */
export function useWalletResultQuery(input: WalletResultQueryInput, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: queryKeys.overviewWalletResult(input),
    queryFn: () => apiClient<WalletResultResponse>(buildWalletResultPath(input)),
    placeholderData: (previous: WalletResultResponse | undefined) => previous,
    staleTime: 45_000,
    enabled: (options?.enabled ?? true) && Boolean(input.walletAddress),
  });
}

/** Stores the reference asset per wallet and chain, then refetches every range of the wallet result. */
export function useSetReferenceAssetMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { walletAddress: string; chainId: number; assetKey: string }) =>
      apiClient<{ assetKey: string }>("/api/wallet/overview/wallet-result/reference-asset", { method: "POST", body: input }),
    onSuccess: (_data, input) =>
      queryClient.invalidateQueries({ queryKey: ["overview-wallet-result", input.chainId, input.walletAddress] }),
  });
}
