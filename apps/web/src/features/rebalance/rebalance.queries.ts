import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/queries/apiClient";
import { queryKeys } from "@/queries/keys";

import type { RebalanceContextDto, RebalancePlanDto, RebalancePlanRequestBody } from "./rebalance.types";

export type RebalancePositionRef = { chainId: number; walletAddress: string; tokenId: string };

export function buildRebalanceContextPath({ chainId, walletAddress, tokenId }: RebalancePositionRef) {
  return `/api/rebalance/context?${new URLSearchParams({ walletAddress, chainId: String(chainId), tokenId }).toString()}`;
}

/** Live state: short-lived and never shared across positions or chains. */
export function getRebalanceContextQueryOptions(position: RebalancePositionRef) {
  return {
    queryKey: queryKeys.rebalanceContext(position),
    queryFn: () => apiClient<RebalanceContextDto>(buildRebalanceContextPath(position)),
    staleTime: 15_000,
    retry: false,
  };
}

export function useRebalanceContextQuery(position: RebalancePositionRef) {
  return useQuery(getRebalanceContextQueryOptions(position));
}

export function requestRebalancePlan(body: RebalancePlanRequestBody) {
  return apiClient<RebalancePlanDto>("/api/rebalance/plan", { method: "POST", body });
}
