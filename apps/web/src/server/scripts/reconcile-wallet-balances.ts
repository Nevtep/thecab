// Read-only: compares the wallet token balances rebuilt from the analysed history with
// the on-chain balances at the last analysed block (F7-T3). Writes nothing.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { reconcileWalletBalances } from "@/server/analysis/engine-v2/accounting/wallet-balance-reconciliation";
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

loadLocalEnvFile();

async function main() {
  const walletAddress = process.argv[2]?.toLowerCase();
  const chainId = Number(process.argv[3] ?? 8453);
  if (!walletAddress) {
    throw new Error("usage: npm run accounting:balances -- <wallet> [chainId]");
  }

  const result = await reconcileWalletBalances({ chainId, walletAddress });
  if (!result) throw new Error("no analysed history for this wallet");
  const { rows } = result;

  console.log(`block ${result.block}, ${result.transactionCount} transactions, ${rows.length} tokens`);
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
