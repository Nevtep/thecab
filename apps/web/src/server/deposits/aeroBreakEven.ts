/**
 * AERO break-even price (spec 018): the AERO price at which the AERO a deposit earned
 * exactly pays for its impermanent loss after its other income.
 * break-even = (−IL − otherIncomeUsd) / aeroEarned, in USD per AERO.
 *
 * Persisted inputs (IL of a closed deposit, claimed AERO, other income) come from the
 * deposits read model; pending AERO, the current price and an open deposit's IL are read
 * at request time and never written back.
 */
import { listProtocolContracts } from "@/server/protocols/registry";
import { hasWithdrawal, holdValueUsd, type DepositReturnLifecycle } from "@/server/deposits/depositReturn";
import { depositPending, type PendingRewards, type PendingTokenMetadata } from "@/server/live/pending";
import type { PortfolioAssetBreakEvenView } from "@/server/deposits/positionBreakEven";
import type { LiveSnapshotResult } from "@/server/live/snapshot";

export type AeroBreakEvenStatus = "covered_by_other_income" | "covered" | "not_covered" | "no_aero" | "unavailable";

/** `realized` for closed deposits, `current` for open ones (changes with the market). */
export type AeroBreakEvenBasis = "realized" | "current" | "mixed";

/** What the deposits read model stores for the block. */
export type AeroBreakEvenInputs = {
  /** LP value minus HODL value of a closed deposit at its exit prices; null when the engine has none. */
  ilUsd: number | null;
  ilReasonCodes: string[];
  /** AERO (legacy and new, 1:1) claimed by the deposit and its migration chain. */
  aeroClaimed: number | null;
  /** Rewards and fees owned by the deposit that are not AERO, in USD at claim time. */
  otherIncomeUsd: number | null;
  reasonCodes: string[];
};

export type AeroBreakEvenView = {
  basis: AeroBreakEvenBasis;
  ilUsd: number | null;
  aeroEarned: {
    claimed: number | null;
    pending: number | null;
    total: number | null;
    /** The total is unknown; the claimed AERO is shown only as a lower bound, marked partial. */
    claimedIsLowerBound: boolean;
  };
  otherIncomeUsd: number | null;
  /** Rewards shown for the deposit (claimed, USD at claim time): FR-013. */
  rewardsUsd: number | null;
  /** Rewards plus impermanent loss. */
  differenceVsHoldingUsd: number | null;
  breakEvenPriceUsd: number | null;
  currentAeroPriceUsd: number | null;
  /** currentPrice / breakEven − 1. */
  marginPct: number | null;
  status: AeroBreakEvenStatus;
  reasonCodes: string[];
};

export type PoolAeroBreakEvenView = AeroBreakEvenView & { includedCount: number; excludedCount: number };

export const BREAK_EVEN_REASONS = {
  inputsNotMaterialized: "break_even_inputs_not_materialized",
  ilCoverage: "il_unavailable_coverage",
  ilMultipleExits: "il_unavailable_multiple_exits",
  ilPartialWithdrawal: "il_unavailable_partial_withdrawal",
  ilTransferIn: "il_unavailable_transfer_in",
  ilHoldUnpriced: "il_unavailable_hold_unpriced",
  ilMigrated: "il_unavailable_migrated_position",
  aeroQuantity: "aero_quantity_unavailable",
  aeroTokenNotListed: "aero_token_not_listed_for_chain",
  otherIncomeUnpriced: "other_income_unpriced",
  pendingUnavailable: "pending_aero_unavailable",
  pendingShared: "earned_shared_across_gauge_positions",
  priceUnavailable: "aero_price_unavailable",
  priceStale: "aero_price_stale",
  depositsExcluded: "earned_aero_deposits_excluded",
  earnedSummaryOutdated: "earned_aero_summary_outdated",
} as const;

const unique = (codes: string[]) => [...new Set(codes)];

/** Every AERO token of a chain, legacy and new: one token for the break-even (spec 018 decision 4). */
export function aeroTokenAddresses(chainId: number) {
  return new Set(listProtocolContracts({ chainId, role: "aero_token" }).map((entry) => entry.address.toLowerCase()));
}

/** The new AERO and the legacy AERO of a chain, kept apart. */
export function aeroTokenVersions(chainId: number) {
  const entries = listProtocolContracts({ chainId, role: "aero_token" });
  return {
    newAero: entries.find((entry) => entry.protocolVersion === "aero")?.address.toLowerCase() ?? null,
    legacyAero: entries.find((entry) => entry.protocolVersion !== "aero")?.address.toLowerCase() ?? null,
  };
}

function newAeroAddress(chainId: number) {
  return aeroTokenVersions(chainId).newAero;
}

export function computeAeroBreakEven(input: {
  basis: AeroBreakEvenBasis;
  ilUsd: number | null;
  aeroClaimed: number | null;
  aeroPending: number | null;
  /** Set when the pending AERO could not be known: the claimed AERO is then a lower bound. */
  pendingUnknown?: boolean;
  otherIncomeUsd: number | null;
  rewardsUsd: number | null;
  currentAeroPriceUsd: number | null;
  reasonCodes: string[];
}): AeroBreakEvenView {
  const pendingUnknown = input.pendingUnknown ?? false;
  const total = input.aeroClaimed === null || pendingUnknown ? null : input.aeroClaimed + (input.aeroPending ?? 0);
  const view: AeroBreakEvenView = {
    basis: input.basis,
    ilUsd: input.ilUsd,
    aeroEarned: {
      claimed: input.aeroClaimed,
      pending: input.aeroPending,
      total,
      claimedIsLowerBound: pendingUnknown && input.aeroClaimed !== null,
    },
    otherIncomeUsd: input.otherIncomeUsd,
    rewardsUsd: input.rewardsUsd,
    differenceVsHoldingUsd: input.ilUsd === null || input.rewardsUsd === null ? null : input.rewardsUsd + input.ilUsd,
    breakEvenPriceUsd: null,
    currentAeroPriceUsd: input.currentAeroPriceUsd,
    marginPct: null,
    status: "unavailable",
    reasonCodes: unique(input.reasonCodes),
  };
  if (input.ilUsd === null || total === null || input.otherIncomeUsd === null || input.currentAeroPriceUsd === null) return view;
  const toCover = -input.ilUsd - input.otherIncomeUsd;
  if (toCover <= 0) return { ...view, status: "covered_by_other_income" };
  if (!(total > 0)) return { ...view, status: "no_aero" };
  const breakEvenPriceUsd = toCover / total;
  return {
    ...view,
    breakEvenPriceUsd,
    marginPct: input.currentAeroPriceUsd / breakEvenPriceUsd - 1,
    status: input.currentAeroPriceUsd >= breakEvenPriceUsd ? "covered" : "not_covered",
  };
}

/** The new AERO's price from a fresh live read; a stale copy or a missing price is never used. */
export function liveAeroPrice(result: LiveSnapshotResult | null, chainId: number): { priceUsd: number | null; reasonCodes: string[] } {
  if (!result || result.status === "unavailable") return { priceUsd: null, reasonCodes: [BREAK_EVEN_REASONS.priceUnavailable] };
  if (result.status === "stale") return { priceUsd: null, reasonCodes: [BREAK_EVEN_REASONS.priceStale] };
  const address = newAeroAddress(chainId);
  const price = address ? result.snapshot.tokenInfo?.[address]?.price?.usd ?? null : null;
  return typeof price === "number" && Number.isFinite(price) && price > 0
    ? { priceUsd: price, reasonCodes: [] }
    : { priceUsd: null, reasonCodes: [BREAK_EVEN_REASONS.priceUnavailable] };
}

/**
 * Pending AERO of one open deposit. AERO the gauge reports for several positions together
 * is never split between them.
 */
export function pendingAero(input: {
  pending: PendingRewards | null;
  positionReasonCodes: string[];
  chainId: number;
}): { amount: number | null; reasonCodes: string[] } {
  if (input.positionReasonCodes.includes(BREAK_EVEN_REASONS.pendingShared)) {
    return { amount: null, reasonCodes: [BREAK_EVEN_REASONS.pendingShared] };
  }
  const unavailable = { amount: null, reasonCodes: [BREAK_EVEN_REASONS.pendingUnavailable] };
  if (!input.pending || !input.pending.complete || input.pending.stale) return unavailable;
  // Every pending AERO, emissions and fees, as the claimed AERO counts every AERO claim.
  // Legacy and new AERO are one token for the break-even: the conversion keeps the quantity 1:1.
  const aero = aeroTokenAddresses(input.chainId);
  const items = input.pending.items.filter((item) => aero.has(item.tokenAddress.toLowerCase()));
  if (items.some((item) => item.shared)) return { amount: null, reasonCodes: [BREAK_EVEN_REASONS.pendingShared] };
  if (items.some((item) => item.amount === null)) return unavailable;
  return { amount: items.reduce((sum, item) => sum + (item.amount ?? 0), 0), reasonCodes: [] };
}

type BreakEvenRow = {
  status: string;
  coverageStatus: string;
  coverageReasonCodes: string[];
  currentValueUsd: number;
  totalRewardsUsd: number;
  aeroBreakEvenInputs?: AeroBreakEvenInputs | null;
  lifecycle?: DepositReturnLifecycle;
};

/** IL of an open deposit, live value against holding what was put in at live prices. */
function openImpermanentLoss(row: BreakEvenRow, livePrice: (token: string) => number | null) {
  const lifecycle = row.lifecycle ?? [];
  if (row.coverageStatus !== "full") {
    return { ilUsd: null, reasonCodes: [BREAK_EVEN_REASONS.ilCoverage, ...row.coverageReasonCodes] };
  }
  if (hasWithdrawal(lifecycle)) return { ilUsd: null, reasonCodes: [BREAK_EVEN_REASONS.ilPartialWithdrawal] };
  if (lifecycle.some((event) => event.eventType === "transfer_in")) return { ilUsd: null, reasonCodes: [BREAK_EVEN_REASONS.ilTransferIn] };
  const holdUsd = holdValueUsd(lifecycle, livePrice);
  return holdUsd === null
    ? { ilUsd: null, reasonCodes: [BREAK_EVEN_REASONS.ilHoldUnpriced] }
    : { ilUsd: row.currentValueUsd - holdUsd, reasonCodes: [] };
}

/**
 * Block of one deposit at request time, from its persisted inputs and the live read. The row
 * must already carry the live overlay (`applyLiveDepositValues`) for an open deposit.
 */
export function liveDepositAeroBreakEven(input: {
  row: BreakEvenRow;
  price: { priceUsd: number | null; reasonCodes: string[] };
  /** Open deposits only; ignored for closed ones. */
  pending: { amount: number | null; reasonCodes: string[] } | null;
  livePrice?: (token: string) => number | null;
}): AeroBreakEvenView {
  const closed = input.row.status === "closed";
  const basis = closed ? "realized" : "current";
  const persisted = input.row.aeroBreakEvenInputs;
  if (!persisted) {
    return computeAeroBreakEven({
      basis, ilUsd: null, aeroClaimed: null, aeroPending: null, otherIncomeUsd: null,
      rewardsUsd: input.row.totalRewardsUsd, currentAeroPriceUsd: input.price.priceUsd,
      reasonCodes: [BREAK_EVEN_REASONS.inputsNotMaterialized],
    });
  }
  const il = closed
    ? { ilUsd: persisted.ilUsd, reasonCodes: persisted.ilReasonCodes }
    : openImpermanentLoss(input.row, input.livePrice ?? (() => null));
  const pending = closed ? { amount: null, reasonCodes: [] } : (input.pending ?? { amount: null, reasonCodes: [BREAK_EVEN_REASONS.pendingUnavailable] });
  return computeAeroBreakEven({
    basis,
    ilUsd: il.ilUsd,
    aeroClaimed: persisted.aeroClaimed,
    aeroPending: pending.amount,
    pendingUnknown: !closed && pending.amount === null,
    otherIncomeUsd: persisted.otherIncomeUsd,
    rewardsUsd: input.row.totalRewardsUsd,
    currentAeroPriceUsd: input.price.priceUsd,
    reasonCodes: [...il.reasonCodes, ...persisted.reasonCodes, ...pending.reasonCodes, ...input.price.reasonCodes],
  });
}

/**
 * The same block over a pool's manual deposits: Σ IL, Σ AERO, Σ other income and the break-even
 * of those sums. Any unavailable deposit makes the pool unavailable, never a confident total.
 */
export function aggregateAeroBreakEven(
  blocks: AeroBreakEvenView[],
  price: { priceUsd: number | null; reasonCodes: string[] },
): PoolAeroBreakEvenView | null {
  if (blocks.length === 0) return null;
  const included = blocks.filter((block) => block.status !== "unavailable");
  const excludedCount = blocks.length - included.length;
  const bases = new Set(blocks.map((block) => block.basis));
  const basis: AeroBreakEvenBasis = bases.size === 1 ? [...bases][0]! : "mixed";
  const sum = (values: Array<number | null>) => values.reduce<number>((total, value) => total + (value ?? 0), 0);
  const counts = { includedCount: included.length, excludedCount };
  if (excludedCount > 0) {
    return {
      ...computeAeroBreakEven({
        basis, ilUsd: null, aeroClaimed: null, aeroPending: null, otherIncomeUsd: null, rewardsUsd: null,
        currentAeroPriceUsd: price.priceUsd,
        reasonCodes: blocks.flatMap((block) => (block.status === "unavailable" ? block.reasonCodes : [])),
      }),
      ...counts,
    };
  }
  const pendingValues = blocks.map((block) => block.aeroEarned.pending);
  return {
    ...computeAeroBreakEven({
      basis,
      ilUsd: sum(blocks.map((block) => block.ilUsd)),
      aeroClaimed: sum(blocks.map((block) => block.aeroEarned.claimed)),
      aeroPending: pendingValues.some((value) => value !== null) ? sum(pendingValues) : null,
      otherIncomeUsd: sum(blocks.map((block) => block.otherIncomeUsd)),
      rewardsUsd: sum(blocks.map((block) => block.rewardsUsd)),
      currentAeroPriceUsd: price.priceUsd,
      reasonCodes: price.reasonCodes,
    }),
    ...counts,
  };
}

/**
 * Adds the block to deposit rows that already carry the live overlay, from one live read: its
 * price, each open deposit's pending AERO and live IL. Nothing is written back.
 */
export function applyAeroBreakEven<T extends BreakEvenRow & { depositId: string }>(
  rows: T[],
  input: { result: LiveSnapshotResult | null; chainId: number; metadata: PendingTokenMetadata },
): Array<T & { aeroBreakEven: AeroBreakEvenView }> {
  const price = liveAeroPrice(input.result, input.chainId);
  const snapshot = input.result && input.result.status !== "unavailable" ? input.result.snapshot : null;
  const livePrice = (token: string) => snapshot?.tokenInfo?.[token.toLowerCase()]?.price?.usd ?? null;
  return rows.map((row) => {
    const key = row.depositId.toLowerCase();
    const position = snapshot?.positions.find((item) => `${item.chainId}:${item.positionManager}:${item.tokenId}`.toLowerCase() === key);
    const pending = row.status === "closed" ? null : pendingAero({
      pending: depositPending(input.result, row.depositId, input.metadata, newAeroAddress(input.chainId)),
      positionReasonCodes: position?.reasonCodes ?? [],
      chainId: input.chainId,
    });
    return { ...row, aeroBreakEven: liveDepositAeroBreakEven({ row, price, pending, livePrice }) };
  });
}

/** The block of one pool over its manual deposits (strategies are not deposits, so never included). */
export function poolAeroBreakEven<T extends BreakEvenRow & { depositId: string; poolId: string }>(
  rows: T[],
  poolId: string,
  input: { result: LiveSnapshotResult | null; chainId: number; metadata: PendingTokenMetadata },
): PoolAeroBreakEvenView | null {
  const blocks = applyAeroBreakEven(rows.filter((row) => row.poolId === poolId), input).map((row) => row.aeroBreakEven);
  return aggregateAeroBreakEven(blocks, liveAeroPrice(input.result, input.chainId));
}

/** The wallet-wide `earned_aero` row of the portfolio read model (spec 018 FR-012). */
export type EarnedAeroSummary = {
  claimedAero: number;
  heldAero: number;
  soldAero: number;
  soldProceedsUsd: number;
  unpricedSoldAero: number;
  /** In identified locks: still earned, with the break-even basis of its deposit (spec 018 decision 8). */
  lockedAero: number;
  /** In a lock that cannot be resolved (identity unknown, merged, split, managed, migrated, moved). */
  lockUnresolvedAero: number;
  /**
   * AERO sent out of the wallet by a plain transfer: a withdrawal, counted as sold at the price stored for
   * the transfer time (spec 018 decision 8). Apart from `soldAero`, which is what swaps sold.
   */
  withdrawnAero: number;
  withdrawnProceedsUsd: number;
  /** A withdrawal with no stored price at the transfer: unresolved, never guessed. */
  unpricedWithdrawnAero: number;
  bridgedAero: number;
  unclassifiedAero: number;
  reasonCodes: string[];
};

export type PortfolioAeroBreakEvenView = {
  status: AeroBreakEvenStatus;
  /** `partial` when deposits were left out or an AERO outflow could not be classified or priced. */
  coverage: "full" | "partial";
  reasonCodes: string[];
  includedCount: number;
  excludedCount: number;
  ilUsd: number | null;
  otherIncomeUsd: number | null;
  rewardsUsd: number | null;
  differenceVsHoldingUsd: number | null;
  /** Σ AERO earned (claimed and pending) by the included deposits. */
  aeroEarnedTotal: number | null;
  /** FR-011: Σ(−IL − other income) / Σ AERO earned, every earned AERO at the current price. */
  averageBreakEvenPriceUsd: number | null;
  earned: EarnedAeroSummary | null;
  pendingAero: number | null;
  /** Σ(−IL − other income) − sold proceeds. */
  remainingToCoverUsd: number | null;
  /** `no_aero`: what is left to cover with no AERO to sell. */
  uncoveredUsd: number | null;
  /** FR-012: remaining / (held + locked + pending AERO). */
  breakEvenPriceUsd: number | null;
  currentAeroPriceUsd: number | null;
  marginPct: number | null;
  /** FR-014 over the closed deposits that share each volatile asset; set by the Overview service. */
  assetBreakEven?: PortfolioAssetBreakEvenView[];
};

/**
 * Wallet-wide AERO break-even (spec 018 FR-011, FR-012): what the included deposits still need,
 * after the USD their sold AERO brought, over the AERO that can still be sold. Unavailable
 * deposits are left out and counted; the figure is then partial, never a confident total.
 */
export function portfolioAeroBreakEven(input: {
  blocks: AeroBreakEvenView[];
  earned: EarnedAeroSummary | null;
  /** The stored summary predates `lockUnresolvedAero`: no figure from it until the wallet is analyzed again. */
  earnedOutdated?: boolean;
  price: { priceUsd: number | null; reasonCodes: string[] };
}): PortfolioAeroBreakEvenView | null {
  if (input.blocks.length === 0) return null;
  const included = input.blocks.filter((block) => block.status !== "unavailable");
  const excluded = input.blocks.filter((block) => block.status === "unavailable");
  const sum = (values: Array<number | null>) => values.reduce<number>((total, value) => total + (value ?? 0), 0);
  const view: PortfolioAeroBreakEvenView = {
    status: "unavailable",
    coverage: excluded.length > 0 || input.earnedOutdated || (input.earned?.reasonCodes.length ?? 0) > 0 ? "partial" : "full",
    reasonCodes: unique([
      ...excluded.flatMap((block) => block.reasonCodes),
      ...(input.earned ? input.earned.reasonCodes : [input.earnedOutdated ? BREAK_EVEN_REASONS.earnedSummaryOutdated : BREAK_EVEN_REASONS.inputsNotMaterialized]),
      ...input.price.reasonCodes,
    ]),
    includedCount: included.length,
    excludedCount: excluded.length,
    ilUsd: null,
    otherIncomeUsd: null,
    rewardsUsd: null,
    differenceVsHoldingUsd: null,
    aeroEarnedTotal: null,
    averageBreakEvenPriceUsd: null,
    earned: input.earned,
    pendingAero: null,
    remainingToCoverUsd: null,
    uncoveredUsd: null,
    breakEvenPriceUsd: null,
    currentAeroPriceUsd: input.price.priceUsd,
    marginPct: null,
  };
  if (included.length === 0) return view;
  const ilUsd = sum(included.map((block) => block.ilUsd));
  const otherIncomeUsd = sum(included.map((block) => block.otherIncomeUsd));
  const rewardsUsd = sum(included.map((block) => block.rewardsUsd));
  const aeroEarnedTotal = sum(included.map((block) => block.aeroEarned.total));
  const pendingAero = sum(included.map((block) => block.aeroEarned.pending));
  const toCover = -ilUsd - otherIncomeUsd;
  const summed = {
    ...view,
    ilUsd,
    otherIncomeUsd,
    rewardsUsd,
    differenceVsHoldingUsd: rewardsUsd + ilUsd,
    aeroEarnedTotal,
    averageBreakEvenPriceUsd: toCover > 0 && aeroEarnedTotal > 0 ? toCover / aeroEarnedTotal : null,
    pendingAero,
  };
  // The earned AERO row covers every deposit; with some left out, its sales and held AERO
  // would offset losses of deposits it was not earned by. No rule splits it, so no figure.
  if (excluded.length > 0) return { ...summed, reasonCodes: unique([...summed.reasonCodes, BREAK_EVEN_REASONS.depositsExcluded]) };
  if (!input.earned || input.price.priceUsd === null) return summed;
  const price = input.price.priceUsd;
  const remaining = toCover - input.earned.soldProceedsUsd - input.earned.withdrawnProceedsUsd;
  // Locked AERO is still earned AERO of its deposit, valued at the current price like the held one.
  const sellable = input.earned.heldAero + input.earned.lockedAero + pendingAero;
  const settled = { ...summed, remainingToCoverUsd: remaining };
  if (toCover <= 0) return { ...settled, status: "covered_by_other_income" };
  if (remaining <= 0) return { ...settled, status: "covered" };
  if (!(sellable > 0)) return { ...settled, status: "no_aero", uncoveredUsd: remaining };
  const breakEvenPriceUsd = remaining / sellable;
  return {
    ...settled,
    breakEvenPriceUsd,
    marginPct: price / breakEvenPriceUsd - 1,
    status: price >= breakEvenPriceUsd ? "covered" : "not_covered",
  };
}
