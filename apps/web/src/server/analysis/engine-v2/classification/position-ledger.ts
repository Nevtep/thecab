/**
 * What each position is owed. `DecreaseLiquidity` only credits principal to the
 * position; a later `Collect` pays it out together with the fees. So the split of
 * a collect depends on the history of the same `manager:tokenId`, and on nothing
 * else. Without the position's opening in that history, an amount above the known
 * principal cannot be told apart from principal decreased before it, so only the
 * verified LP migration path reads it as fees, and stays partial when it does.
 *
 * The history is complete only while the wallet keeps custody. A transaction that
 * leaves the NFT with anyone else hides what that holder did with the position, so
 * what was known about it is dropped, also if the NFT comes back.
 */
import { ZERO_ADDRESS, type AbiRegistryEntry, type Address, type MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { registryKind } from "@/server/analysis/decoded-history/abi-registry";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";

import { readPositions, type Amounts, type Position } from "./aero-draft";

export type PositionState = {
  /** Principal decreased and not yet collected. */
  owed: Amounts;
  openingKnown: boolean;
  /** Liquidity in the position; null or absent when the history does not give it. */
  liquidity?: bigint | null;
};

/** State of a `manager:tokenId` just before a transaction. */
export type PositionStateBefore = (positionKey: string) => PositionState;

const UNKNOWN_STATE: PositionState = { owed: [0n, 0n], openingKnown: false };

/** Liquidity after a transaction. Only a position seen from its mint has a known total. */
function liquidityAfter(position: Position, before: PositionState) {
  const start = position.minted ? 0n : before.openingKnown ? before.liquidity ?? null : null;
  if (start === null || position.liquidityDelta === null) return null;
  const total = start + position.liquidityDelta;
  return total < 0n ? null : total;
}

/**
 * Whether the position still holds anything after a transaction: closed only on
 * burn, or with no liquidity and no principal left to collect.
 */
export function positionClosure(position: Position, before: PositionState) {
  if (position.burned) return "burned" as const;
  const liquidity = liquidityAfter(position, before);
  if (liquidity === null) return "unknown" as const;
  return liquidity === 0n && splitCollect(position, before).owedAfter.every((amount) => amount === 0n)
    ? "emptied" as const
    : "remaining" as const;
}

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

/**
 * Whether the position cannot change without the wallet's history showing it after
 * this transaction. Only where the NFT ends up matters: transit through a router or
 * migrator is covered by the logs of the same transaction. A gauge counts only when
 * the wallet itself sent the transaction that staked there, and only if it is known
 * as one: in the Aero catalog, or by the verified ABI that already classifies
 * its stake calls (legacy gauges).
 */
function keepsCustody(input: {
  position: Position;
  tx: MoralisDecodedTransaction;
  wallet: string;
  registry: Map<Address, AbiRegistryEntry>;
  gauges: ReadonlyMap<string, string>;
}) {
  const { owner } = input.position;
  if (owner === null || owner === input.wallet || owner === ZERO_ADDRESS) return true;
  return input.tx.from_address?.toLowerCase() === input.wallet && (
    input.gauges.has(owner)
    || registryKind(input.registry.get(owner as Address) ?? null) === "gauge"
  );
}

/** Walks the history in chronological order and keeps the state before each transaction. */
export function buildPositionLedger(input: {
  transactions: MoralisDecodedTransaction[];
  walletAddress: string;
  chainId: number;
  registry: Map<Address, AbiRegistryEntry>;
  /** Every gauge of the Aero catalog. */
  gauges?: ReadonlyMap<string, string>;
}) {
  const wallet = input.walletAddress.toLowerCase();
  const gauges = input.gauges ?? new Map<string, string>();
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
      current.set(key, keepsCustody({ position, tx, wallet, registry: input.registry, gauges })
        ? {
          owed: splitCollect(position, state).owedAfter,
          openingKnown: state.openingKnown || Boolean(position.minted),
          liquidity: liquidityAfter(position, state),
        }
        : UNKNOWN_STATE);
    }
    beforeByHash.set(tx.hash.toLowerCase(), before);
  }
  return (txHash: string): PositionStateBefore => (positionKey) => (
    beforeByHash.get(txHash.toLowerCase())?.get(positionKey) ?? UNKNOWN_STATE
  );
}
