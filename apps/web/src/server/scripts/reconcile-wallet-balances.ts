// Read-only: compares the wallet token balances rebuilt from the analysed history with
// the on-chain balances at the last analysed block (F7-T3). Writes nothing.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  reconcileWalletBalances,
  type WalletBalanceReconciliation,
} from "@/server/analysis/engine-v2/accounting/wallet-balance-reconciliation";
import { closeDb } from "@/server/db/client";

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

/**
 * What the CLI prints and its exit code. The check fails (exit 1) on any token that
 * does not match, and is inconclusive (exit 1) while transactions were skipped for
 * an unconfirmed receipt or lack the fee the wallet paid.
 */
export function reconciliationReport(result: WalletBalanceReconciliation) {
  const { rows } = result;
  const unconfirmed = result.unconfirmedReceiptCount ?? 0;
  const missingFees = result.missingFeeCount ?? 0;
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  const lines = [
    `block ${result.block}, ${result.transactionCount} transactions, ${rows.length} tokens`,
    ...rows.filter((row) => row.status !== "match").map((row) =>
      `${row.status.toUpperCase()} ${row.tokenAddress} rebuilt=${row.rebuiltRaw} onChain=${row.onChainRaw ?? "-"} difference=${row.differenceRaw ?? "-"}`),
    `match ${count("match")}, differs ${count("differs")}, unavailable ${count("on_chain_unavailable")}, incomplete ${count("rebuilt_incomplete")}`,
    `unconfirmed receipts ${unconfirmed}, missing fees ${missingFees}`,
  ];
  if (unconfirmed > 0 || missingFees > 0) lines.push("INCONCLUSIVE: some transactions were not fully counted");
  const exitCode = rows.some((row) => row.status !== "match") || unconfirmed > 0 || missingFees > 0 ? 1 : 0;
  return { lines, exitCode };
}

async function main() {
  loadLocalEnvFile();
  const walletAddress = process.argv[2]?.toLowerCase();
  const chainId = Number(process.argv[3] ?? 8453);
  if (!walletAddress) {
    throw new Error("usage: npm run accounting:balances -- <wallet> [chainId]");
  }

  const result = await reconcileWalletBalances({ chainId, walletAddress });
  if (!result) throw new Error("no analysed history for this wallet");
  const report = reconciliationReport(result);
  for (const line of report.lines) console.log(line);
  process.exitCode = report.exitCode;
}

// Runs only as the CLI entry point, so tests can import the report.
if (/reconcile-wallet-balances\.ts$/.test(process.argv[1] ?? "")) {
  main()
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDb();
    });
}
