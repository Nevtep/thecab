import { formatUnits } from "viem";

import { sumDecimals } from "@/server/analysis/engine-v2/accounting/money";

import type { LiveSnapshotResult } from "./snapshot";

export const LIVE_IDLE_BALANCE_REASON = "live_idle_balance";
export const LIVE_IDLE_STALE_REASON = "live_idle_stale";
export const LIVE_IDLE_UNAVAILABLE_REASON = "live_idle_balance_unavailable";

type IdleLot = {
  tokenAddress: string;
  amountRaw: string;
  aheadRaw: string;
  walletBookedRaw: string;
  valueUsd: string | null;
  symbol: string | null;
  decimals: number | null;
};

function withReason<T extends IdleRow>(row: T, reason: string, partial: boolean): T {
  return {
    ...row,
    coverageStatus: partial ? "partial" : row.coverageStatus,
    coverageReasonCodes: row.coverageReasonCodes.includes(reason) ? row.coverageReasonCodes : [...row.coverageReasonCodes, reason],
  };
}

type IdleRow = {
  currentResidualValueUsd: number;
  coveredEndDayUtc?: string | null;
  coverageStatus: string;
  coverageReasonCodes: string[];
  residualTokens?: Array<{ tokenAddress: string; symbol: string | null; amountFormatted: string | null; valueUsd: number | null }>;
  idleLots?: IdleLot[];
};

/**
 * What is left of a lot once `spent` of its token left the wallet, oldest amounts first:
 * what arrived before the lot goes before it.
 */
function remainingOf(lot: IdleLot, spent: bigint) {
  const amount = BigInt(lot.amountRaw);
  const fromLot = spent - BigInt(lot.aheadRaw);
  return fromLot <= 0n ? amount : fromLot >= amount ? 0n : amount - fromLot;
}

/**
 * A pool's idle balance as of the live block (decision 2026-12-11, `AGENTS.md` amendment): the
 * wallet's live balance of each token, when below what the books hold, spends the difference
 * first in, first out over the lots the analysis left open. Display only: nothing is stored.
 * A last-good read, or a balance carried from an earlier read, spends it too, flagged with its
 * age; a token with no balance stays as analyzed, dated with the last analyzed day and flagged as
 * not live, while the pool's other tokens are still spent. Lots keep the value of the events that left them idle.
 */
export function applyLiveIdleBalances<T extends IdleRow>(rows: T[], result: LiveSnapshotResult | null): Array<T & { idleValueAsOf?: string | null }> {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  const balances = snapshot?.walletBalances ?? {};
  return rows.map((row) => {
    const lots = row.idleLots ?? [];
    if (lots.length === 0) return row;
    const balanceOf = (token: string) => (snapshot === null ? undefined : balances[token.toLowerCase()]);
    // Each token stands on its own read: one unreadable token does not stop another being spent.
    const unreadable = new Set(lots.filter((lot) => balanceOf(lot.tokenAddress) === undefined).map((lot) => lot.tokenAddress.toLowerCase()));
    if (unreadable.size === new Set(lots.map((lot) => lot.tokenAddress.toLowerCase())).size) {
      return { ...withReason(row, LIVE_IDLE_UNAVAILABLE_REASON, true), idleValueAsOf: row.coveredEndDayUtc ?? null };
    }

    const byToken = new Map<string, { lot: IdleLot; remaining: bigint }[]>();
    for (const lot of lots) {
      const live = balanceOf(lot.tokenAddress);
      const booked = BigInt(lot.walletBookedRaw);
      const spent = live === undefined ? 0n : booked > BigInt(live) ? booked - BigInt(live) : 0n;
      const entries = byToken.get(lot.tokenAddress) ?? [];
      entries.push({ lot, remaining: remainingOf(lot, spent) });
      byToken.set(lot.tokenAddress, entries);
    }
    const residualTokens = [...byToken].flatMap(([tokenAddress, entries]) => {
      // A token not read keeps what the analysis left, as analyzed.
      if (unreadable.has(tokenAddress.toLowerCase())) {
        const analyzed = row.residualTokens?.find((token) => token.tokenAddress.toLowerCase() === tokenAddress.toLowerCase());
        if (analyzed) return [analyzed];
      }
      const amount = entries.reduce((sum, entry) => sum + entry.remaining, 0n);
      if (amount === 0n) return [];
      // A lot spent in full holds nothing to value, priced or not.
      const values = entries.filter((entry) => entry.remaining > 0n).map(({ lot, remaining }) => (lot.valueUsd === null
        ? null
        : remaining === BigInt(lot.amountRaw) ? Number(lot.valueUsd) : (Number(lot.valueUsd) * Number(remaining)) / Number(BigInt(lot.amountRaw))));
      const { symbol, decimals } = entries[0]!.lot;
      return [{
        tokenAddress,
        symbol,
        amountFormatted: decimals === null ? null : formatUnits(amount, decimals),
        valueUsd: values.some((value) => value === null) ? null : Number(sumDecimals(values)),
      }];
    });
    // Balances carried from an earlier read, and tokens left as analyzed, date the idle with the oldest.
    const carried = [...byToken.keys()].flatMap((token) => (unreadable.has(token.toLowerCase()) ? [] : snapshot!.walletBalancesAsOf?.[token.toLowerCase()] ?? []));
    const dates = [...carried, ...(unreadable.size > 0 && row.coveredEndDayUtc ? [row.coveredEndDayUtc] : [])].sort();
    const stale = result!.status === "stale" || carried.length > 0;
    let shown = withReason({ ...row, residualTokens, currentResidualValueUsd: Number(sumDecimals(residualTokens.map((token) => token.valueUsd ?? 0))) }, stale ? LIVE_IDLE_STALE_REASON : LIVE_IDLE_BALANCE_REASON, stale);
    if (unreadable.size > 0) shown = withReason(shown, LIVE_IDLE_UNAVAILABLE_REASON, true);
    return { ...shown, idleValueAsOf: dates[0] ?? snapshot!.capturedAt };
  });
}
