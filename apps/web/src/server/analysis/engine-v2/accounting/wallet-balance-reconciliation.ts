// Compares the wallet token balances rebuilt from the analysed history with the
// on-chain balances at the last analysed block (F7-T3). Reads only; writes nothing.
import { and, asc, eq, inArray } from "drizzle-orm";
import { erc20Abi, type Address } from "viem";

import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";
import {
  compareWalletBalances,
  countMissingWalletFees,
  countUnconfirmedReceipts,
  rebuildWalletBalances,
  type WalletBalanceComparison,
  type WalletBalanceTransaction,
} from "@/server/analysis/engine-v2/accounting/wallet-balances";
import { getDb } from "@/server/db/client";
import { canonicalAssetMovements, canonicalTransactions } from "@/server/db/schema";
import { multicall } from "@/server/live/multicall";
import { alchemyRpc } from "@/server/providers/alchemy/rpc";

export type WalletBalanceReconciliation = {
  block: string;
  transactionCount: number;
  /** Transactions without a confirmed receipt: their movements are not counted. */
  unconfirmedReceiptCount?: number;
  /** Wallet-sent transactions without fee data: the native rebuild is incomplete. */
  missingFeeCount?: number;
  rows: WalletBalanceComparison[];
};

/** The wallet's stored transactions and movements, oldest block first. */
export async function loadWalletBalanceHistory(input: { chainId: number; walletAddress: string }) {
  const db = getDb();
  const transactions = await db.select({
    id: canonicalTransactions.id,
    blockNumber: canonicalTransactions.blockNumber,
    blockTimestamp: canonicalTransactions.blockTimestamp,
    fromAddress: canonicalTransactions.fromAddress,
    receiptStatus: canonicalTransactions.receiptStatus,
    transactionFeeNative: canonicalTransactions.transactionFeeNative,
  }).from(canonicalTransactions).where(and(
    eq(canonicalTransactions.chainId, input.chainId),
    eq(canonicalTransactions.walletAddress, input.walletAddress),
  )).orderBy(asc(canonicalTransactions.blockNumber));
  const ids = transactions.map((tx) => tx.id);
  const movements = ids.length > 0
    // Only the wallet's own movements: a transaction can carry thousands of others' transfers.
    ? await db.select({
      canonicalTransactionId: canonicalAssetMovements.canonicalTransactionId,
      assetType: canonicalAssetMovements.assetType,
      tokenAddress: canonicalAssetMovements.tokenAddress,
      direction: canonicalAssetMovements.direction,
      amountRaw: canonicalAssetMovements.amountRaw,
      movementKind: canonicalAssetMovements.movementKind,
    }).from(canonicalAssetMovements).where(and(
      eq(canonicalAssetMovements.chainId, input.chainId),
      eq(canonicalAssetMovements.walletAddress, input.walletAddress),
      inArray(canonicalAssetMovements.direction, ["in", "out"]),
    ))
    : [];
  const movementsByTx = new Map<string, WalletBalanceTransaction["movements"]>();
  for (const movement of movements) {
    const list = movementsByTx.get(movement.canonicalTransactionId) ?? [];
    list.push({
      assetType: movement.assetType,
      tokenAddress: movement.tokenAddress,
      direction: movement.direction,
      amountRaw: movement.amountRaw,
      movementKind: movement.movementKind,
    });
    movementsByTx.set(movement.canonicalTransactionId, list);
  }
  return {
    lastBlock: transactions.length > 0 ? BigInt(transactions.at(-1)!.blockNumber) : null,
    transactions: transactions.map((tx) => ({ ...tx, movements: movementsByTx.get(tx.id) ?? [] })),
  };
}

async function readOnChainBalances(input: { chainId: number; walletAddress: string; block: bigint; tokens: string[] }) {
  const onChain = new Map<string, string>();
  const unavailable = new Set<string>();
  const erc20 = input.tokens.filter((token) => token !== NATIVE_TOKEN_ADDRESS);
  const results = await multicall({
    chainId: input.chainId,
    block: input.block,
    calls: erc20.map((token) => ({
      target: token as Address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [input.walletAddress as Address],
    })),
  });
  erc20.forEach((token, index) => {
    const result = results[index];
    if (result?.status === "success") onChain.set(token, String(result.value));
    else unavailable.add(token);
  });
  if (input.tokens.includes(NATIVE_TOKEN_ADDRESS)) {
    try {
      const balance = await alchemyRpc<string>("eth_getBalance", [input.walletAddress, `0x${input.block.toString(16)}`], { chainId: input.chainId });
      onChain.set(NATIVE_TOKEN_ADDRESS, BigInt(balance).toString());
    } catch {
      unavailable.add(NATIVE_TOKEN_ADDRESS);
    }
  }
  return { onChain, unavailable };
}

/** Null when the wallet has no analysed history. */
export async function reconcileWalletBalances(input: { chainId: number; walletAddress: string }): Promise<WalletBalanceReconciliation | null> {
  const walletAddress = input.walletAddress.toLowerCase();
  const history = await loadWalletBalanceHistory({ chainId: input.chainId, walletAddress });
  if (history.lastBlock === null) return null;
  const rebuilt = rebuildWalletBalances({ walletAddress, transactions: history.transactions });
  const { onChain, unavailable } = await readOnChainBalances({
    chainId: input.chainId,
    walletAddress,
    block: history.lastBlock,
    tokens: [...rebuilt.keys()],
  });
  const missingFeeCount = countMissingWalletFees(walletAddress, history.transactions);
  return {
    block: history.lastBlock.toString(),
    missingFeeCount,
    transactionCount: history.transactions.length,
    unconfirmedReceiptCount: countUnconfirmedReceipts(history.transactions),
    rows: compareWalletBalances({
      rebuilt,
      onChain,
      unavailable,
      incomplete: new Set(missingFeeCount > 0 ? [NATIVE_TOKEN_ADDRESS] : []),
    }),
  };
}
