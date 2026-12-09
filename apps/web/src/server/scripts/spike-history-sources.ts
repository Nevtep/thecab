/**
 * Spike (Aero F0): can Alchemy replace Moralis wallet-history discovery?
 * Read-only. Collects tx hashes that Alchemy's asset-transfers API links to a
 * wallet, and probes receipts and trace methods on a few txs.
 *
 * Usage: tsx src/server/scripts/spike-history-sources.ts <wallet> <outFile> [sampleHash...]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

function loadLocalEnvFile() {
  const envFilePath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envFilePath)) return;

  for (const line of readFileSync(envFilePath, "utf8").split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith("#")) continue;
    const separatorIndex = trimmedLine.indexOf("=");
    if (separatorIndex <= 0) continue;
    const key = trimmedLine.slice(0, separatorIndex).trim();
    const value = trimmedLine.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!process.env[key]) process.env[key] = value;
  }
}

type Transfer = { hash: string; blockNum: string; category: string };
type TransfersPage = { transfers: Transfer[]; pageKey?: string };

const CATEGORIES = ["external", "internal", "erc20", "erc721", "erc1155"];

function shortError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/https?:\/\/\S+/g, "<url>").slice(0, 160);
}

async function main() {
  loadLocalEnvFile();
  const [wallet, outFile, ...samples] = process.argv.slice(2);
  if (!/^0x[a-fA-F0-9]{40}$/.test(wallet ?? "") || !outFile) {
    throw new Error("usage: spike-history-sources.ts <wallet> <outFile> [sampleHash...]");
  }

  const { alchemyRpc } = await import("@/server/providers/alchemy/rpc");

  const byHash = new Map<string, { block: number; categories: Set<string>; dirs: Set<string> }>();
  const stats: Record<string, number> = {};

  for (const direction of ["fromAddress", "toAddress"] as const) {
    let pageKey: string | undefined;
    let pages = 0;
    do {
      const page = await alchemyRpc<TransfersPage>("alchemy_getAssetTransfers", [{
        [direction]: wallet,
        category: CATEGORIES,
        fromBlock: "0x0",
        toBlock: "latest",
        maxCount: "0x3e8",
        excludeZeroValue: false,
        order: "asc",
        pageKey,
      }]);
      pages += 1;
      for (const transfer of page.transfers) {
        const hash = transfer.hash.toLowerCase();
        const entry = byHash.get(hash) ?? { block: Number(transfer.blockNum), categories: new Set<string>(), dirs: new Set<string>() };
        entry.categories.add(transfer.category);
        entry.dirs.add(direction);
        byHash.set(hash, entry);
      }
      pageKey = page.pageKey;
    } while (pageKey && pages < 200);
    stats[`${direction}_pages`] = pages;
  }

  const probes: Record<string, Record<string, string>> = {};
  for (const hash of samples) {
    const probe: Record<string, string> = {};
    for (const [label, method, params] of [
      ["receipt", "eth_getTransactionReceipt", [hash]],
      ["trace_transaction", "trace_transaction", [hash]],
      ["debug_callTracer", "debug_traceTransaction", [hash, { tracer: "callTracer" }]],
    ] as const) {
      try {
        const result = await alchemyRpc<unknown>(method, [...params]);
        const size = Array.isArray(result)
          ? `ok array(${result.length})`
          : result && typeof result === "object"
            ? `ok keys(${Object.keys(result).length})${"logs" in result ? ` logs(${(result as { logs: unknown[] }).logs.length})` : ""}`
            : "ok";
        probe[label] = size;
      } catch (error) {
        probe[label] = `ERR ${shortError(error)}`;
      }
    }
    probes[hash.slice(0, 12)] = probe;
  }

  writeFileSync(outFile, JSON.stringify({
    wallet: wallet.toLowerCase(),
    stats,
    txCount: byHash.size,
    txs: Object.fromEntries([...byHash.entries()].map(([hash, v]) => [hash, [v.block, [...v.categories].join("+"), [...v.dirs].join("+")]])),
    probes,
  }));
  console.log(JSON.stringify({ txCount: byHash.size, stats, probes }, null, 2));
}

main().catch((error) => {
  console.error(shortError(error));
  process.exit(1);
});
