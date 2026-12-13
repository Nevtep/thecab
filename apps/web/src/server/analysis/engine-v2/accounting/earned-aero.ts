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
  /**
   * Swaps: the earned AERO's share of what the swap received, in USD. Withdrawals (`cash_out`): the
   * amount at the price stored for the transfer time. Null when it cannot be split or priced.
   */
  proceedsUsd: string | null;
  /**
   * The claim event that paid this AERO, so a sale can be traced to the deposit that claimed it
   * (spec 018 FR-015); null when the books lost it, for example AERO that came back from a lock.
   */
  claimEventId: string | null;
  /** Position of the AERO in the books' arrival order, so AERO a lock gives back keeps its place (FIFO by claim arrival). */
  arrival?: number;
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
  /**
   * Earned AERO sitting in an identified lock, by the claim that paid it. A lock is a holding state:
   * the AERO keeps its claim, so its deposit and its break-even basis (spec 018 decision 8). Optional so
   * stored projections from before this field still read.
   */
  lockedClaims?: Array<{ claimEventId: string | null; tokenAddress: string; amountRaw: string }>;
  /** Earned AERO whose lock cannot be resolved (identity unknown, merged, split, managed, migrated, moved), by claim. */
  lockUnresolvedClaims?: Array<{ claimEventId: string | null; tokenAddress: string; amountRaw: string }>;
  outflows: EarnedAeroOutflow[];
  reasonCodes: string[];
};

export const EARNED_AERO_REASONS = {
  swapProceedsUnknown: "earned_aero_swap_proceeds_unknown",
  outflowUnclassified: "earned_aero_outflow_unclassified",
  bridged: "earned_aero_bridged",
  withdrawalPriceMissing: "earned_aero_withdrawal_price_missing",
  arrivalUntracked: "earned_aero_arrival_untracked",
  lockUnresolved: "earned_aero_lock_unresolved",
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
    if (flow.purpose === "cash_out" && flow.proceedsUsd === null) codes.add(EARNED_AERO_REASONS.withdrawalPriceMissing);
    if (flow.purpose === "deployment" || flow.purpose === "unclassified" || flow.purpose === "other") codes.add(EARNED_AERO_REASONS.outflowUnclassified);
    if (flow.purpose === "bridge_out") codes.add(EARNED_AERO_REASONS.bridged);
  }
  if (input.untracked) codes.add(EARNED_AERO_REASONS.arrivalUntracked);
  if (input.lockUnresolved) codes.add(EARNED_AERO_REASONS.lockUnresolved);
  return [...codes];
}

/** What happened to the AERO one deposit claimed, from the claims that paid it (spec 018 FR-015). */
export type DepositEarnedAeroFate = {
  /**
   * Sold in a swap, or withdrawn from the wallet by a plain transfer, with known proceeds. A withdrawal
   * counts as sold at the price of the transfer time, whatever the transfer paid for (spec 018 decision 8).
   */
  soldAero: number;
  soldProceedsUsd: number;
  /** Still in the wallet. */
  heldAero: number;
  /** In an identified lock: still this deposit's AERO, with the same break-even basis (spec 018 decision 8). */
  lockedAero: number;
  /** Bridged, deployed, in a staking that cannot be resolved, spent with unknown proceeds, or never seen in the books. */
  unresolvedAero: number;
  reasonCodes: string[];
};

export const FATE_REASONS = {
  claimShared: "earned_aero_claim_shared_by_deposits",
} as const;

const AERO_DECIMALS_UNIT = 10n ** 18n;
const toAero = (raw: bigint) => Number(raw / AERO_DECIMALS_UNIT) + Number(raw % AERO_DECIMALS_UNIT) / 1e18;

/**
 * Assigns each sale to the deposits whose claimed AERO it consumed. The books consume AERO oldest
 * claim first (`consumeResidualLots`), so a sale already names the claims it spent; each claim
 * belongs to the deposit that owns its reward. A claim paid to several deposits has no order
 * between them, so its AERO is left unresolved for each, never split by a guess.
 */
export function depositEarnedAeroFates(input: {
  earned: EarnedAeroProjection;
  /** Deposits that own the AERO reward of each claim event (the row deposit of a migration chain). */
  claimOwners: ReadonlyMap<string, readonly string[]>;
  /** AERO each claim event paid to manual deposits (`earnedAeroArrivals`, summed over tokens). */
  arrivals: ReadonlyMap<string, bigint>;
}): Map<string, DepositEarnedAeroFate> {
  type Work = { sold: bigint; proceeds: number; held: bigint; locked: bigint; unresolved: bigint; reasons: Set<string> };
  const work = new Map<string, Work>();
  const of = (deposit: string) => {
    const entry = work.get(deposit) ?? { sold: 0n, proceeds: 0, held: 0n, locked: 0n, unresolved: 0n, reasons: new Set<string>() };
    work.set(deposit, entry);
    return entry;
  };
  const traced = new Map<string, bigint>();
  const trace = (claim: string, amount: bigint) => traced.set(claim, (traced.get(claim) ?? 0n) + amount);
  const sole = (claim: string | null) => {
    const owners = claim ? input.claimOwners.get(claim) ?? [] : [];
    return owners.length === 1 ? owners[0]! : null;
  };

  for (const outflow of input.earned.outflows) {
    // A lock is a holding state, not a sale: what it holds is read from `lockedClaims`, not from the outflow.
    if (outflow.purpose === "unlock" || outflow.purpose === "lock" || !outflow.claimEventId) continue;
    const amount = BigInt(outflow.amountRaw);
    trace(outflow.claimEventId, amount);
    const deposit = sole(outflow.claimEventId);
    if (!deposit) continue;
    const entry = of(deposit);
    if ((outflow.purpose === "swap" || outflow.purpose === "cash_out") && outflow.proceedsUsd !== null) {
      entry.sold += amount;
      entry.proceeds += Number(outflow.proceedsUsd);
      continue;
    }
    entry.unresolved += amount;
    entry.reasons.add(
      outflow.purpose === "swap" ? EARNED_AERO_REASONS.swapProceedsUnknown
        : outflow.purpose === "cash_out" ? EARNED_AERO_REASONS.withdrawalPriceMissing
        : outflow.purpose === "bridge_out" ? EARNED_AERO_REASONS.bridged
        : EARNED_AERO_REASONS.outflowUnclassified,
    );
  }
  for (const held of input.earned.heldClaims) {
    if (!held.claimEventId) continue;
    const amount = BigInt(held.amountRaw);
    trace(held.claimEventId, amount);
    const deposit = sole(held.claimEventId);
    if (deposit) of(deposit).held += amount;
  }
  for (const locked of input.earned.lockedClaims ?? []) {
    if (!locked.claimEventId) continue;
    const amount = BigInt(locked.amountRaw);
    trace(locked.claimEventId, amount);
    const deposit = sole(locked.claimEventId);
    if (deposit) of(deposit).locked += amount;
  }
  for (const lost of input.earned.lockUnresolvedClaims ?? []) {
    if (!lost.claimEventId) continue;
    const amount = BigInt(lost.amountRaw);
    trace(lost.claimEventId, amount);
    const deposit = sole(lost.claimEventId);
    if (!deposit) continue;
    const entry = of(deposit);
    entry.unresolved += amount;
    entry.reasons.add(EARNED_AERO_REASONS.lockUnresolved);
  }
  for (const [claim, expected] of input.arrivals) {
    const owners = input.claimOwners.get(claim) ?? [];
    const seen = traced.get(claim) ?? 0n;
    if (owners.length === 1) {
      if (seen < expected) {
        const entry = of(owners[0]!);
        entry.unresolved += expected - seen;
        entry.reasons.add(EARNED_AERO_REASONS.arrivalUntracked);
      }
    } else {
      // The whole claim, wherever the books put it: no deposit can be told apart in it.
      for (const owner of owners) {
        const entry = of(owner);
        entry.unresolved += expected;
        entry.reasons.add(FATE_REASONS.claimShared);
      }
    }
  }
  return new Map([...work].map(([deposit, entry]) => [deposit, {
    soldAero: toAero(entry.sold),
    soldProceedsUsd: entry.proceeds,
    heldAero: toAero(entry.held),
    lockedAero: toAero(entry.locked),
    unresolvedAero: toAero(entry.unresolved),
    reasonCodes: [...entry.reasons],
  }]));
}
