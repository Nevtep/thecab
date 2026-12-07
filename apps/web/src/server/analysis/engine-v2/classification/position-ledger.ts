/**
 * What each position is owed. `DecreaseLiquidity` only credits principal to the
 * position; a later `Collect` pays it out together with the fees. So the split of
 * a collect depends on the history of the same `manager:tokenId`, and on nothing
 * else. Without the position's opening in that history, an amount above the known
 * principal cannot be told apart from principal decreased before it, so only the
 * verified LP migration path reads it as fees, and stays partial when it does.
 */
import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";

import { readPositions, type Amounts, type Position } from "./aero-draft";

export type PositionState = {
  /** Principal decreased and not yet collected. */
  owed: Amounts;
  openingKnown: boolean;
};

/** State of a `manager:tokenId` just before a transaction. */
export type PositionStateBefore = (positionKey: string) => PositionState;

const UNKNOWN_STATE: PositionState = { owed: [0n, 0n], openingKnown: false };

/** Principal and fees of what a transaction collected, given what was owed before it. */
export function splitCollect(position: Position, before: PositionState) {
  const owed: Amounts = [...before.owed];
  const principal: Amounts = [0n, 0n];
  const fees: Amounts = [0n, 0n];
  for (const step of position.steps) {
    for (const index of [0, 1] as const) {
      const amount = step.amounts[index];
      if (step.kind === "decrease") {
        owed[index] += amount;
        continue;
      }
      const paid = amount < owed[index] ? amount : owed[index];
      owed[index] -= paid;
      principal[index] += paid;
      fees[index] += amount - paid;
    }
  }
  const openingKnown = before.openingKnown || Boolean(position.minted);
  return {
    principal,
    fees,
    owedAfter: owed,
    openingKnown,
    // LP migration only: a decrease in the same transaction keeps its verified `Collect - Decrease` rule.
    feesKnown: openingKnown || position.decrease !== null,
  };
}

/** Walks the history in chronological order and keeps the state before each transaction. */
export function buildPositionLedger(input: {
  transactions: MoralisDecodedTransaction[];
  walletAddress: string;
  chainId: number;
}) {
  const current = new Map<string, PositionState>();
  const beforeByHash = new Map<string, Map<string, PositionState>>();
  for (const tx of input.transactions) {
    if (tx.receipt_status !== "1") continue;
    const movements = extractCanonicalMovements({ walletAddress: input.walletAddress, transaction: tx });
    const before = new Map<string, PositionState>();
    for (const position of readPositions({ tx, chainId: input.chainId, movements })) {
      const key = `${position.manager}:${position.tokenId}`;
      const state = current.get(key) ?? UNKNOWN_STATE;
      before.set(key, state);
      current.set(key, {
        owed: splitCollect(position, state).owedAfter,
        openingKnown: state.openingKnown || Boolean(position.minted),
      });
    }
    beforeByHash.set(tx.hash.toLowerCase(), before);
  }
  return (txHash: string): PositionStateBefore => (positionKey) => (
    beforeByHash.get(txHash.toLowerCase())?.get(positionKey) ?? UNKNOWN_STATE
  );
}
