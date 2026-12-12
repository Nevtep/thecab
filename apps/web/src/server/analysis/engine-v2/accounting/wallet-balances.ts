import { parseUnits } from "viem";

import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";

/**
 * Wallet token balances rebuilt from the observed history, and their comparison
 * with on-chain balances (F7-T3). A difference is reported as it is: its cause is
 * never guessed.
 */

export type WalletBalanceMovement = {
  assetType: string;
  tokenAddress: string | null;
  direction: string;
  amountRaw: string | null;
  movementKind: string;
};

export type WalletBalanceTransaction = {
  fromAddress: string | null;
  /** "1" succeeded, "0" reverted; anything else ("unknown") is unconfirmed and books no movement. */
  receiptStatus: string;
  /** Fee in native units, as a decimal string (gas plus L1 fee). */
  transactionFeeNative: string | null;
  movements: WalletBalanceMovement[];
};

const SUCCEEDED = "1";
const REVERTED = "0";

/**
 * Transactions the wallet sent whose fee is not known: the rebuilt native balance
 * misses that debit, so it is incomplete rather than a zero-fee result.
 */
export function countMissingWalletFees(
  walletAddress: string,
  transactions: Array<Pick<WalletBalanceTransaction, "fromAddress" | "transactionFeeNative">>,
) {
  const wallet = walletAddress.toLowerCase();
  return transactions.filter((tx) => tx.fromAddress?.toLowerCase() === wallet && !tx.transactionFeeNative).length;
}

/** Transactions whose outcome is not known: a rebuild over them is not conclusive. */
export function countUnconfirmedReceipts(transactions: Array<Pick<WalletBalanceTransaction, "receiptStatus">>) {
  return transactions.filter((tx) => tx.receiptStatus !== SUCCEEDED && tx.receiptStatus !== REVERTED).length;
}

/**
 * The fee the wallet paid for a transaction, in native base units: only for the
 * transactions it sent, reverted ones included. Null when it paid none.
 */
export function walletPaidFeeRaw(
  walletAddress: string,
  tx: { fromAddress: string | null; transactionFeeNative: string | null },
): bigint | null {
  if (tx.fromAddress?.toLowerCase() !== walletAddress.toLowerCase() || !tx.transactionFeeNative) return null;
  const fee = parseUnits(tx.transactionFeeNative, 18);
  return fee > 0n ? fee : null;
}

/**
 * Books one transaction into running balances: the fee the wallet paid, then (when it succeeded)
 * each of the wallet's movements. Returns the tokens it changed. Shared by the final rebuild and
 * the per-day rebuild, so both count a transaction in one way.
 */
export function applyTransactionToBalances(
  walletAddress: string,
  balances: Map<string, bigint>,
  tx: WalletBalanceTransaction,
): Set<string> {
  const changed = new Set<string>();
  const add = (tokenAddress: string, amount: bigint) => {
    balances.set(tokenAddress, (balances.get(tokenAddress) ?? 0n) + amount);
    changed.add(tokenAddress);
  };
  const fee = walletPaidFeeRaw(walletAddress, tx);
  if (fee !== null) add(NATIVE_TOKEN_ADDRESS, -fee);
  // A reverted transaction moved nothing but its fee; an unconfirmed one is not booked.
  if (tx.receiptStatus !== SUCCEEDED) return changed;

  for (const movement of tx.movements) {
    if (movement.direction !== "in" && movement.direction !== "out") continue;
    if (movement.movementKind === "failed_internal_transfer" || !movement.amountRaw) continue;
    const tokenAddress = movement.assetType === "native"
      ? NATIVE_TOKEN_ADDRESS
      : movement.assetType === "erc20" ? movement.tokenAddress?.toLowerCase() : null;
    if (!tokenAddress) continue;
    const amount = BigInt(movement.amountRaw);
    add(tokenAddress, movement.direction === "in" ? amount : -amount);
  }
  return changed;
}

export function rebuildWalletBalances(input: {
  walletAddress: string;
  transactions: WalletBalanceTransaction[];
}): Map<string, string> {
  const wallet = input.walletAddress.toLowerCase();
  // Native ETH is always compared: a wallet whose history shows none may still hold some.
  const balances = new Map<string, bigint>([[NATIVE_TOKEN_ADDRESS, 0n]]);
  for (const tx of input.transactions) applyTransactionToBalances(wallet, balances, tx);
  return new Map([...balances].map(([tokenAddress, amount]) => [tokenAddress, amount.toString()]));
}

export type WalletBalanceComparison = {
  tokenAddress: string;
  rebuiltRaw: string;
  onChainRaw: string | null;
  /** On-chain minus rebuilt. */
  differenceRaw: string | null;
  /** `rebuilt_incomplete`: the rebuild misses data (a fee), so no difference is computed. */
  status: "match" | "differs" | "on_chain_unavailable" | "rebuilt_incomplete";
};

export function compareWalletBalances(input: {
  rebuilt: Map<string, string>;
  onChain: Map<string, string>;
  /** Tokens whose on-chain balance could not be read. */
  unavailable: Set<string>;
  /** Tokens whose rebuilt balance is known to miss data. */
  incomplete?: Set<string>;
}): WalletBalanceComparison[] {
  return [...input.rebuilt.keys()].sort().map((tokenAddress) => {
    const rebuiltRaw = input.rebuilt.get(tokenAddress)!;
    const onChainRaw = input.onChain.get(tokenAddress);
    if (onChainRaw === undefined || input.unavailable.has(tokenAddress)) {
      return { tokenAddress, rebuiltRaw, onChainRaw: null, differenceRaw: null, status: "on_chain_unavailable" };
    }
    if (input.incomplete?.has(tokenAddress)) {
      return { tokenAddress, rebuiltRaw, onChainRaw, differenceRaw: null, status: "rebuilt_incomplete" };
    }
    const difference = BigInt(onChainRaw) - BigInt(rebuiltRaw);
    return {
      tokenAddress,
      rebuiltRaw,
      onChainRaw,
      differenceRaw: difference.toString(),
      status: difference === 0n ? "match" : "differs",
    };
  });
}
