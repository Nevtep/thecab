import { formatUnits } from "viem";

import { sumDecimals } from "@/server/analysis/engine-v2/accounting/money";

import type { LiveSnapshotResult } from "./snapshot";

export const LIVE_IDLE_BALANCE_REASON = "live_idle_balance";
export const LIVE_IDLE_STALE_REASON = "live_idle_stale";

type IdleLot = {
  tokenAddress: string;
  amountRaw: string;
  aheadRaw: string;
  walletBookedRaw: string;
  valueUsd: string | null;
  symbol: string | null;
  decimals: number | null;
};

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
 * A last-good read spends it too, flagged with its age; with no balance the idle stays as
 * analyzed, dated with the last analyzed day. Lots keep the value of the events that left them idle.
 */
export function applyLiveIdleBalances<T extends IdleRow>(rows: T[], result: LiveSnapshotResult | null): Array<T & { idleValueAsOf?: string | null }> {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  const balances = snapshot?.walletBalances ?? {};
  return rows.map((row) => {
    const lots = row.idleLots ?? [];
    if (lots.length === 0) return row;
    const readable = snapshot !== null && lots.every((lot) => balances[lot.tokenAddress.toLowerCase()] !== undefined);
    if (!readable) return { ...row, idleValueAsOf: row.coveredEndDayUtc ?? null };

    const byToken = new Map<string, { lot: IdleLot; remaining: bigint }[]>();
    for (const lot of lots) {
      const booked = BigInt(lot.walletBookedRaw);
      const live = BigInt(balances[lot.tokenAddress.toLowerCase()]!);
      const spent = booked > live ? booked - live : 0n;
      const entries = byToken.get(lot.tokenAddress) ?? [];
      entries.push({ lot, remaining: remainingOf(lot, spent) });
      byToken.set(lot.tokenAddress, entries);
    }
    const residualTokens = [...byToken].flatMap(([tokenAddress, entries]) => {
      const amount = entries.reduce((sum, entry) => sum + entry.remaining, 0n);
      if (amount === 0n) return [];
      const values = entries.map(({ lot, remaining }) => (lot.valueUsd === null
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
    const stale = result!.status === "stale";
    const reason = stale ? LIVE_IDLE_STALE_REASON : LIVE_IDLE_BALANCE_REASON;
    return {
      ...row,
      residualTokens,
      currentResidualValueUsd: Number(sumDecimals(residualTokens.map((token) => token.valueUsd ?? 0))),
      idleValueAsOf: snapshot!.capturedAt,
      coverageStatus: stale ? "partial" : row.coverageStatus,
      coverageReasonCodes: row.coverageReasonCodes.includes(reason) ? row.coverageReasonCodes : [...row.coverageReasonCodes, reason],
    };
  });
}
