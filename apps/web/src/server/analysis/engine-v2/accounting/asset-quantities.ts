/**
 * Daily quantity per asset of a wallet on a chain (spec 017 FR-012, spec 022 open question 2).
 *
 * The wallet side is the balance rebuilt from the observed movements (the same rebuild the balance
 * check compares with the chain), kept at the end of each UTC day. The position side is the
 * principal held inside Aero positions, from the deposit and strategy read models. Neither side
 * uses a price: a quantity is known when its value is not.
 *
 * Known limit, never netted away or estimated: a position's quantity is the one of its last
 * recorded event. How a pool shifts the pair between events is not stored, so every token with a
 * position quantity carries `asset_quantity_position_basis`.
 */
import { formatUnits } from "viem";

import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";
import {
  applyTransactionToBalances,
  countUnconfirmedReceipts,
  type WalletBalanceTransaction,
} from "@/server/analysis/engine-v2/accounting/wallet-balances";
import { heldByOpenPositions, type PositionHistory } from "@/server/analysis/position-quantities";

export const ASSET_QUANTITY_REASON = {
  positionBasis: "asset_quantity_position_basis",
  decimalsUnknown: "asset_quantity_decimals_unknown",
  nativeFeeMissing: "asset_quantity_native_fee_missing",
  unconfirmedReceipts: "asset_quantity_unconfirmed_receipts",
  lockExcluded: "asset_quantity_lock_excluded",
  differsFromChain: "asset_quantity_wallet_differs_from_chain",
} as const;

export type QuantityTransaction = WalletBalanceTransaction & { occurredAt: Date };

/** The quantity of a token at the end of a UTC day; stored only on the days it changes. */
export type AssetQuantityPoint = { day: string; quantity: number; walletQuantity: number; positionQuantity: number };

export type TokenQuantityHistory = {
  tokenAddress: string;
  decimals: number;
  points: AssetQuantityPoint[];
  reasonCodes: string[];
};

export type AssetQuantityHistory = {
  chainId: number;
  walletAddress: string;
  /** Last UTC day the quantities stand for; later days are not known. */
  asOfDay: string;
  tokens: TokenQuantityHistory[];
  /** Tokens left out because their decimals are unknown. */
  unresolvedTokens: string[];
  reasonCodes: string[];
};

const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const NOISE = 1e-12;

/** Wallet balance of each token at the end of each day it changed (native fees included). */
export function rebuildWalletBalancesByDay(input: { walletAddress: string; transactions: QuantityTransaction[] }) {
  const wallet = input.walletAddress.toLowerCase();
  const ordered = [...input.transactions].sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  const balances = new Map<string, bigint>();
  const byToken = new Map<string, Array<{ day: string; raw: bigint }>>();
  let index = 0;
  while (index < ordered.length) {
    const day = dayOf(ordered[index].occurredAt);
    const changed = new Set<string>();
    for (; index < ordered.length && dayOf(ordered[index].occurredAt) === day; index += 1) {
      for (const token of applyTransactionToBalances(wallet, balances, ordered[index])) changed.add(token);
    }
    for (const token of changed) {
      const points = byToken.get(token) ?? [];
      const raw = balances.get(token) ?? 0n;
      if (points.length === 0 || points[points.length - 1].raw !== raw) points.push({ day, raw });
      byToken.set(token, points);
    }
  }
  return { byToken };
}

/** The value in force at a day, from points sorted by day; null before the first one. */
function stepAt<T extends { day: string }>(points: T[], day: string): T | null {
  let found: T | null = null;
  for (const point of points) {
    if (point.day > day) break;
    found = point;
  }
  return found;
}

export function buildAssetQuantityHistory(input: {
  chainId: number;
  walletAddress: string;
  asOfDay: string;
  transactions: QuantityTransaction[];
  positions: PositionHistory[];
  /** Receipt tokens of positions (strategy shares, pool LP tokens): they stand for the position, not for an asset. */
  excludedTokens: ReadonlySet<string>;
  decimalsOf: (tokenAddress: string) => number | null;
  /** Tokens a governance lock holds that this history does not count. */
  lockedTokens?: ReadonlySet<string>;
  /** Tokens whose rebuilt balance differs from the chain at the last analysed block. */
  differingTokens?: ReadonlySet<string>;
}): AssetQuantityHistory {
  const wallet = input.walletAddress.toLowerCase();
  const { byToken } = rebuildWalletBalancesByDay({ walletAddress: wallet, transactions: input.transactions });
  const unconfirmed = countUnconfirmedReceipts(input.transactions) > 0;
  const nativeFeeMissing = input.transactions.some((tx) =>
    tx.fromAddress?.toLowerCase() === wallet && !tx.transactionFeeNative);

  // Every day a position changes or closes is a day its quantities can change.
  const positionDays = new Set<string>();
  for (const position of input.positions) {
    if (position.closedDayUtc !== null) positionDays.add(position.closedDayUtc);
    for (const event of position.events) positionDays.add(event.dayUtc);
  }
  const days = [...positionDays].filter((day) => day <= input.asOfDay).sort();
  const heldByDay = new Map<string, Map<string, number>>(days.map((day) => [day, heldByOpenPositions(input.positions, day)]));
  const positionTokens = new Set([...heldByDay.values()].flatMap((held) => [...held.keys()]));

  const tokens: TokenQuantityHistory[] = [];
  const unresolved: string[] = [];
  for (const tokenAddress of [...new Set([...byToken.keys(), ...positionTokens])].sort()) {
    if (input.excludedTokens.has(tokenAddress)) continue;
    const decimals = tokenAddress === NATIVE_TOKEN_ADDRESS ? 18 : input.decimalsOf(tokenAddress);
    if (decimals === null || decimals < 0) {
      unresolved.push(tokenAddress);
      continue;
    }
    const walletPoints = (byToken.get(tokenAddress) ?? []).filter((point) => point.day <= input.asOfDay);
    const candidateDays = [...new Set([...walletPoints.map((point) => point.day), ...days])].sort();

    const points: AssetQuantityPoint[] = [];
    for (const day of candidateDays) {
      const raw = stepAt(walletPoints, day)?.raw ?? 0n;
      const walletQuantity = Number(formatUnits(raw, decimals));
      let held = heldByDay.get(day);
      if (!held) {
        held = heldByOpenPositions(input.positions, day);
        heldByDay.set(day, held);
      }
      const positionQuantity = Math.abs(held?.get(tokenAddress) ?? 0) < NOISE ? 0 : held?.get(tokenAddress) ?? 0;
      const quantity = walletQuantity + positionQuantity;
      const previous = points[points.length - 1];
      if (previous && previous.walletQuantity === walletQuantity && previous.positionQuantity === positionQuantity) continue;
      points.push({ day, quantity, walletQuantity, positionQuantity });
    }

    const reasons = new Set<string>();
    if (points.some((point) => point.positionQuantity > 0)) reasons.add(ASSET_QUANTITY_REASON.positionBasis);
    if (unconfirmed) reasons.add(ASSET_QUANTITY_REASON.unconfirmedReceipts);
    if (tokenAddress === NATIVE_TOKEN_ADDRESS && nativeFeeMissing) reasons.add(ASSET_QUANTITY_REASON.nativeFeeMissing);
    if (input.lockedTokens?.has(tokenAddress)) reasons.add(ASSET_QUANTITY_REASON.lockExcluded);
    if (input.differingTokens?.has(tokenAddress)) reasons.add(ASSET_QUANTITY_REASON.differsFromChain);
    tokens.push({ tokenAddress, decimals, points, reasonCodes: [...reasons].sort() });
  }

  return {
    chainId: input.chainId,
    walletAddress: wallet,
    asOfDay: input.asOfDay,
    tokens,
    unresolvedTokens: unresolved,
    reasonCodes: unresolved.length > 0 ? [ASSET_QUANTITY_REASON.decimalsUnknown] : [],
  };
}
