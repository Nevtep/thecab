import { useQuery } from "@tanstack/react-query";

import { rebalanceTarget } from "@/features/rebalance/rebalanceEligibility";
import type { RebalancePositionRef } from "@/features/rebalance/rebalance.queries";
import { apiClient } from "@/queries/apiClient";
import { queryKeys } from "@/queries/keys";
import type { DecisionBadgeRow, DecisionView } from "@/server/rebalance/decision.service";

/** Read-only eligibility: any concentrated deposit `chainId:positionManager:tokenId`, whatever its manager. */
export type DecisionRef = { chainId: number; walletAddress: string; depositId: string; positionManager: string; tokenId: string; widenPct: number };
export type DecisionWalletRef = { chainId: number; walletAddress: string };

export function decisionRefForDeposit(input: { depositId: string; walletAddress: string; widenPct: number }): DecisionRef | null {
  const match = /^(\d+):(0x[0-9a-fA-F]{40}):(\d+)$/.exec(input.depositId);
  if (!match) return null;
  return {
    chainId: Number(match[1]),
    walletAddress: input.walletAddress.toLowerCase(),
    depositId: input.depositId,
    positionManager: match[2]!.toLowerCase(),
    tokenId: match[3]!,
    widenPct: input.widenPct,
  };
}

/** Transaction eligibility, separate from the analysis: only the chain's rebalance position manager can be signed. */
export function decisionActionTarget(ref: DecisionRef): RebalancePositionRef | null {
  return rebalanceTarget({ chainId: ref.chainId, walletAddress: ref.walletAddress, tokenId: ref.tokenId, positionContractAddress: ref.positionManager });
}

export function buildDecisionPath({ chainId, walletAddress, depositId, widenPct }: DecisionRef) {
  const params = new URLSearchParams({ walletAddress, chainId: String(chainId), depositId, widenPct: String(widenPct) });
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
    queryKey: ref ? queryKeys.rebalanceDecision(ref) : (["rebalance-decision", 0, "", "", 0] as const),
    queryFn: () => apiClient<DecisionView>(buildDecisionPath(ref!)),
    staleTime: 45_000,
    retry: false,
    enabled: ref !== null,
  });
}

export function buildDecisionBadgesPath({ chainId, walletAddress }: DecisionWalletRef) {
  const params = new URLSearchParams({ walletAddress, chainId: String(chainId) });
  return `/api/rebalance/decision/badges?${params.toString()}`;
}

/** One request per wallet and chain; every badge on the page reads its row from this shared query. */
export function getDecisionBadgesQueryOptions(ref: DecisionWalletRef) {
  return {
    queryKey: queryKeys.rebalanceDecisionBadges(ref),
    queryFn: async () => (await apiClient<{ badges: DecisionBadgeRow[] }>(buildDecisionBadgesPath(ref))).badges,
    staleTime: 45_000,
    retry: false,
  };
}

export function useDecisionBadgesQuery(ref: DecisionWalletRef | null) {
  return useQuery({
    ...getDecisionBadgesQueryOptions(ref ?? { chainId: 0, walletAddress: "" }),
    enabled: ref !== null,
  });
}

export function badgeFor(rows: DecisionBadgeRow[], depositId: string) {
  const id = depositId.toLowerCase();
  return rows.find((row) => row.depositId.toLowerCase() === id) ?? null;
}

/** FR-001: a mounted cockpit opens when its deposit becomes out of range; it never closes on its own. */
export function opensOnDefaultChange(previous: boolean, next: boolean) {
  return !previous && next;
}
