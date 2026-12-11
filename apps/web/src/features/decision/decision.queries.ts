import { useQuery } from "@tanstack/react-query";

import { rebalanceTarget } from "@/features/rebalance/rebalanceEligibility";
import type { RebalancePositionRef } from "@/features/rebalance/rebalance.queries";
import { apiClient } from "@/queries/apiClient";
import { queryKeys } from "@/queries/keys";
import type { DecisionView } from "@/server/rebalance/decision.service";

export type DecisionRef = RebalancePositionRef & { depositId: string; widenPct: number };

/** The decision panel of a deposit `chainId:positionManager:tokenId` of the chain's rebalance position manager. */
export function decisionRefForDeposit(input: { depositId: string; walletAddress: string; widenPct: number }): DecisionRef | null {
  const match = /^(\d+):(0x[0-9a-fA-F]{40}):(\d+)$/.exec(input.depositId);
  if (!match) return null;
  const position = rebalanceTarget({ chainId: Number(match[1]), walletAddress: input.walletAddress, tokenId: match[3], positionContractAddress: match[2] });
  return position ? { ...position, depositId: input.depositId, widenPct: input.widenPct } : null;
}

export function buildDecisionPath({ chainId, walletAddress, tokenId, depositId, widenPct }: DecisionRef) {
  const params = new URLSearchParams({ walletAddress, chainId: String(chainId), tokenId, depositId, widenPct: String(widenPct) });
  return `/api/rebalance/decision?${params.toString()}`;
}

/** Live state: short-lived, never shared across deposits or chains. */
export function getDecisionQueryOptions(ref: DecisionRef) {
  return {
    queryKey: queryKeys.rebalanceDecision(ref),
    queryFn: () => apiClient<DecisionView>(buildDecisionPath(ref)),
    staleTime: 45_000,
    retry: false,
  };
}

export function useDecisionQuery(ref: DecisionRef | null) {
  return useQuery({
    queryKey: ref ? queryKeys.rebalanceDecision(ref) : (["rebalance-decision", 0, "", "", "", 0] as const),
    queryFn: () => apiClient<DecisionView>(buildDecisionPath(ref!)),
    staleTime: 45_000,
    retry: false,
    enabled: ref !== null,
  });
}
