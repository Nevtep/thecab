"use client";

import { useQuery } from "@tanstack/react-query";

import { buildPositionsApiQueryString, positionsQueryKeyFilters, type PositionsUrlState } from "@/features/positions/positions.urlState";
import { apiClient } from "@/queries/apiClient";
import { queryKeys } from "@/queries/keys";
import type { PositionDetailResponse, PositionsListResponse } from "@/server/positions/positions.types";

export function buildPositionsApiPath(input: { chainId: number; state: PositionsUrlState }) {
  return `/api/positions?${buildPositionsApiQueryString(input)}`;
}

export function buildPositionDetailApiPath(input: { chainId: number; positionKey: string }) {
  return `/api/positions/${encodeURIComponent(input.positionKey)}?chainId=${input.chainId}`;
}

export function usePositionsListQuery(input: { chainId: number; walletAddress: string; state: PositionsUrlState }, options?: { enabled?: boolean }) {
  return useQuery<PositionsListResponse>({
    queryKey: queryKeys.positions({ chainId: input.chainId, walletAddress: input.walletAddress, filters: positionsQueryKeyFilters(input.state) }),
    queryFn: () => apiClient<PositionsListResponse>(buildPositionsApiPath(input)),
    enabled: (options?.enabled ?? true) && Boolean(input.walletAddress),
    placeholderData: (previous) => previous,
  });
}

export function usePositionDetailQuery(input: { chainId: number; walletAddress: string; positionKey: string }, options?: { enabled?: boolean }) {
  return useQuery<PositionDetailResponse>({
    queryKey: queryKeys.positionDetail(input),
    queryFn: () => apiClient<PositionDetailResponse>(buildPositionDetailApiPath(input)),
    enabled: (options?.enabled ?? true) && Boolean(input.walletAddress) && Boolean(input.positionKey),
    retry: (count, error) => !(error instanceof Error && error.message === "position_not_found") && count < 2,
  });
}
