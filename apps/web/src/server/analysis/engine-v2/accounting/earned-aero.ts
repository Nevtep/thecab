/**
 * AERO earned by manual deposits, followed after its claim (spec 018 FR-012). Each AERO outflow
 * is matched to it with the engine's own arrival-order consumption (`consumeResidualLots`).
 */
import { listProtocolContracts } from "@/server/protocols/registry";

import type { EngineV2RewardProjection } from "./reward-accounting";

/** How earned AERO left the wallet, from the branch of the books that spent it. */
export type EarnedAeroPurpose = "swap" | "lock" | "cash_out" | "bridge_out" | "deployment" | "unclassified" | "other"
  /** Not an outflow: earned AERO a withdrawn lock gave back. */
  | "unlock";

export type EarnedAeroOutflow = {
  eventId: string | null;
  txHash: string;
  occurredAt: Date;
  purpose: EarnedAeroPurpose;
  tokenAddress: string;
  amountRaw: string;
  /** Swaps only: the earned AERO's share of what the swap received, in USD; null when it cannot be split or priced. */
  proceedsUsd: string | null;
  /**
   * The claim event that paid this AERO, so a sale can be traced to the deposit that claimed it
   * (spec 018 FR-015); null when the books lost it, for example AERO that came back from a lock.
   */
  claimEventId: string | null;
};

export type EarnedAeroProjection = {
  /** Earned AERO the books saw arrive (legacy and new, both 18 decimals). */
  claimedRaw: string;
  /** Earned AERO still open in the books. */
  heldRaw: string;
  /** `heldRaw` by token: legacy AERO counts as AERO only once `LiquidMigrated` converts it (spec 017 FR-009). */
  heldByTokenRaw: Record<string, string>;
  /** `heldRaw` by the claim that paid it (spec 018 FR-015); a null claim is AERO whose origin the books lost. */
  heldClaims: Array<{ claimEventId: string | null; tokenAddress: string; amountRaw: string }>;
  outflows: EarnedAeroOutflow[];
  reasonCodes: string[];
};

export const EARNED_AERO_REASONS = {
  swapProceedsUnknown: "earned_aero_swap_proceeds_unknown",
  outflowUnclassified: "earned_aero_outflow_unclassified",
  bridged: "earned_aero_bridged",
  arrivalUntracked: "earned_aero_arrival_untracked",
  lockUnresolved: "earned_aero_lock_unresolved",
  legacyUnmigrated: "earned_aero_legacy_unmigrated",
} as const;

/** AERO amounts each claim event paid to manual deposits, by event and token. */
export function earnedAeroArrivals(rewards: EngineV2RewardProjection[], chainId: number) {
  const aero = new Set(listProtocolContracts({ chainId, role: "aero_token" }).map((entry) => entry.address.toLowerCase()));
  const arrivals = new Map<string, Map<string, bigint>>();
  for (const reward of rewards) {
    const token = reward.tokenAddress?.toLowerCase();
    if (reward.ownerStatus !== "manual_deposit" || !reward.affectsTotals || !reward.sourceDomainEventId || !token || !aero.has(token) || !reward.amountRaw) continue;
    let amount: bigint;
    try {
      amount = BigInt(reward.amountRaw);
    } catch {
      continue;
    }
    const tokens = arrivals.get(reward.sourceDomainEventId) ?? new Map<string, bigint>();
    tokens.set(token, (tokens.get(token) ?? 0n) + amount);
    arrivals.set(reward.sourceDomainEventId, tokens);
  }
  return arrivals;
}

/** Reasons the earned AERO picture is partial: outflows it cannot classify or price. */
export function earnedAeroReasonCodes(input: { outflows: EarnedAeroOutflow[]; untracked: boolean; lockUnresolved?: boolean }) {
  const codes = new Set<string>();
  for (const flow of input.outflows) {
    if (flow.purpose === "swap" && flow.proceedsUsd === null) codes.add(EARNED_AERO_REASONS.swapProceedsUnknown);
    if (flow.purpose === "deployment" || flow.purpose === "unclassified" || flow.purpose === "other") codes.add(EARNED_AERO_REASONS.outflowUnclassified);
    if (flow.purpose === "bridge_out") codes.add(EARNED_AERO_REASONS.bridged);
  }
  if (input.untracked) codes.add(EARNED_AERO_REASONS.arrivalUntracked);
  if (input.lockUnresolved) codes.add(EARNED_AERO_REASONS.lockUnresolved);
  return [...codes];
}
