// Read-only: compares the wallet token balances rebuilt from the analysed history with
// the on-chain balances at the last analysed block (F7-T3). Writes nothing.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { and, asc, eq, inArray } from "drizzle-orm";
import { erc20Abi, type Address } from "viem";

import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";
import {
  compareWalletBalances,
  rebuildWalletBalances,
  type WalletBalanceTransaction,
} from "@/server/analysis/engine-v2/accounting/wallet-balances";
import { closeDb, getDb } from "@/server/db/client";
import { canonicalAssetMovements, canonicalTransactions } from "@/server/db/schema";
import { multicall } from "@/server/live/multicall";
import { alchemyRpc } from "@/server/providers/alchemy/rpc";

function loadLocalEnvFile() {
  const envFilePath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envFilePath)) {
    return;
  }

  for (const line of readFileSync(envFilePath, "utf8").split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmedLine.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = trimmedLine.slice(0, separatorIndex).trim();
    const value = trimmedLine.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

loadLocalEnvFile();

async function loadHistory(input: { chainId: number; walletAddress: string }) {
  const db = getDb();
  const transactions = await db.select({
    id: canonicalTransactions.id,
    blockNumber: canonicalTransactions.blockNumber,
    fromAddress: canonicalTransactions.fromAddress,
    receiptStatus: canonicalTransactions.receiptStatus,
    transactionFeeNative: canonicalTransactions.transactionFeeNative,
  }).from(canonicalTransactions).where(and(
    eq(canonicalTransactions.chainId, input.chainId),
    eq(canonicalTransactions.walletAddress, input.walletAddress),
  )).orderBy(asc(canonicalTransactions.blockNumber));
  const ids = transactions.map((tx) => tx.id);
  const movements = ids.length > 0
    ? await db.select().from(canonicalAssetMovements).where(inArray(canonicalAssetMovements.canonicalTransactionId, ids))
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

async function main() {
  const walletAddress = process.argv[2]?.toLowerCase();
  const chainId = Number(process.argv[3] ?? 8453);
  if (!walletAddress) {
    throw new Error("usage: npm run accounting:balances -- <wallet> [chainId]");
  }

  const history = await loadHistory({ chainId, walletAddress });
  if (history.lastBlock === null) throw new Error("no analysed history for this wallet");
  const rebuilt = rebuildWalletBalances({ walletAddress, transactions: history.transactions });
  const tokens = [...rebuilt.keys()];
  const { onChain, unavailable } = await readOnChainBalances({ chainId, walletAddress, block: history.lastBlock, tokens });
  const rows = compareWalletBalances({ rebuilt, onChain, unavailable });

  console.log(`block ${history.lastBlock}, ${history.transactions.length} transactions, ${rows.length} tokens`);
  for (const row of rows.filter((item) => item.status !== "match")) {
    console.log(`${row.status.toUpperCase()} ${row.tokenAddress} rebuilt=${row.rebuiltRaw} onChain=${row.onChainRaw ?? "-"} difference=${row.differenceRaw ?? "-"}`);
  }
  console.log(`match ${rows.filter((row) => row.status === "match").length}, differs ${rows.filter((row) => row.status === "differs").length}, unavailable ${rows.filter((row) => row.status === "on_chain_unavailable").length}`);
  if (rows.some((row) => row.status !== "match")) process.exitCode = 1;
}
main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
