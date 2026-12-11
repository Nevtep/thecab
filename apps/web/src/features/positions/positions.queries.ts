"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { buildPositionsApiQueryString, positionsQueryKeyFilters, type PositionsUrlState } from "@/features/positions/positions.urlState";
import { apiClient } from "@/queries/apiClient";
import { queryKeys } from "@/queries/keys";
import type { PositionDetailResponse, PositionsListResponse } from "@/server/positions/positions.types";

/**
 * Placeholder data keeps the previous list visible while filters change, but only for the same wallet and chain:
 * switching identity never shows another wallet's or chain's positions.
 */
export function previousForSameIdentity(input: { chainId: number; walletAddress: string }) {
  return <T,>(previous: T | undefined, previousQuery: { queryKey: readonly unknown[] } | undefined) =>
    previousQuery && previousQuery.queryKey[1] === input.chainId && previousQuery.queryKey[2] === input.walletAddress ? previous : undefined;
}

const PENDING = new Set(["queued", "running"]);
const SETTLED = new Set(["ready", "stale", "failed", "not_analyzed"]);

export function analysisJustFinished(previous: string | null, next: string | null) {
  return previous !== null && previous !== next && PENDING.has(previous) && next !== null && SETTLED.has(next);
}

/** What a finished analysis reloads (FR-029): the list, the shared detail and the kind-specific sections. */
export function positionsRefreshKeys(input: { chainId: number; walletAddress: string }) {
  return [
    ["positions", input.chainId, input.walletAddress],
    ["position", input.chainId, input.walletAddress],
    ["deposit", input.chainId],
    ["strategy", input.chainId],
  ];
}

/** Used by the list and by the full-screen detail, which mounts without the list. */
export function useRefreshPositionsOnAnalysisCompletion({ chainId, walletAddress, analysisStatus }: {
  chainId: number;
  walletAddress: string;
  analysisStatus: string | null;
}) {
  const queryClient = useQueryClient();
  const previous = useRef<string | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = analysisStatus;
    if (!walletAddress || !analysisJustFinished(before, analysisStatus)) return;
    for (const queryKey of positionsRefreshKeys({ chainId, walletAddress })) void queryClient.invalidateQueries({ queryKey });
  }, [analysisStatus, chainId, walletAddress, queryClient]);
}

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
    placeholderData: previousForSameIdentity(input),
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
