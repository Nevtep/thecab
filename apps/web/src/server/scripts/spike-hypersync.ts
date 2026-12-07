/**
 * Spike (Aero F0): can Envio HyperSync replace Moralis history discovery on Base?
 * Read-only. Prints counts only; never prints the token.
 *
 * Usage: tsx src/server/scripts/spike-hypersync.ts <wallet> <fixtureJson> [outFile]
 *   fixtureJson: { "<txHash>": [blockNumber, ...] } (Moralis capture used as reference)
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

const ENDPOINT = "https://base.hypersync.xyz/query";

type QueryResponse = {
  data?: Array<{ transactions?: Array<Record<string, unknown>>; logs?: Array<Record<string, unknown>>; traces?: Array<Record<string, unknown>> }>;
  archive_height?: number;
  next_block?: number;
};

async function query(token: string, body: Record<string, unknown>) {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    return { ok: false as const, status: response.status, error: text.replace(token, "<token>").slice(0, 160) };
  }
  return { ok: true as const, json: JSON.parse(text) as QueryResponse };
}

async function main() {
  loadLocalEnvFile();
  const [wallet, fixturePath, outFile] = process.argv.slice(2);
  const token = process.env.ENVIO_API_TOKEN ?? "";
  if (!/^0x[a-fA-F0-9]{40}$/.test(wallet ?? "") || !fixturePath || !token) {
    throw new Error("usage: spike-hypersync.ts <wallet> <fixtureJson> [outFile]; ENVIO_API_TOKEN must be set");
  }
  const lower = wallet.toLowerCase();

  const txs = new Map<string, { block: number; sent: boolean }>();
  let fromBlock = 0;
  let requests = 0;
  let archiveHeight = 0;
  const startedAt = Date.now();
  while (requests < 400) {
    const result = await query(token, {
      from_block: fromBlock,
      join_mode: "JoinNothing",
      transactions: [{ from: [wallet] }, { to: [wallet] }],
      field_selection: { transaction: ["block_number", "hash", "from", "to", "status"] },
    });
    requests += 1;
    if (!result.ok) {
      console.log(JSON.stringify({ stage: "transactions", httpStatus: result.status, error: result.error, requests }));
      return;
    }
    archiveHeight = result.json.archive_height ?? archiveHeight;
    for (const chunk of result.json.data ?? []) {
      for (const tx of chunk.transactions ?? []) {
        const hash = String(tx.hash).toLowerCase();
        txs.set(hash, { block: Number(tx.block_number), sent: String(tx.from ?? "").toLowerCase() === lower });
      }
    }
    const next = result.json.next_block ?? archiveHeight;
    if (next <= fromBlock || next > archiveHeight) break;
    fromBlock = next;
  }
  const elapsedMs = Date.now() - startedAt;

  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as Record<string, [number, ...unknown[]]>;
  const blocks = Object.values(fixture).map((value) => value[0]);
  const lo = Math.min(...blocks);
  const hi = Math.max(...blocks);
  const inRange = [...txs.entries()].filter(([, v]) => v.block >= lo && v.block <= hi);
  const found = new Set(inRange.map(([hash]) => hash));
  const missing = Object.keys(fixture).filter((hash) => !found.has(hash.toLowerCase()));
  const extra = [...found].filter((hash) => !(hash in fixture));

  // Probe: do traces work on Base for this wallet? (internal transactions)
  const traceProbe = await query(token, {
    from_block: lo,
    to_block: lo + 2_000_000,
    traces: [{ from: [wallet] }, { to: [wallet] }],
    field_selection: { trace: ["block_number", "transaction_hash", "from", "to", "value"] },
  });
  let traceSummary: string;
  if (traceProbe.ok) {
    const count = (traceProbe.json.data ?? []).reduce((sum, chunk) => sum + (chunk.traces?.length ?? 0), 0);
    traceSummary = `ok traces in first window: ${count}`;
  } else {
    traceSummary = `ERR ${traceProbe.status} ${traceProbe.error}`;
  }

  if (outFile) writeFileSync(outFile, JSON.stringify(Object.fromEntries(txs)));
  console.log(JSON.stringify({
    requests,
    elapsedMs,
    archiveHeight,
    totalTxsForWallet: txs.size,
    fixtureTxs: Object.keys(fixture).length,
    hypersyncInFixtureRange: found.size,
    missingVsFixture: missing.length,
    extraVsFixture: extra.length,
    missingSample: missing.slice(0, 5).map((hash) => hash.slice(0, 12)),
    traceSummary,
  }, null, 2));
}

main().catch((error) => {
  console.error((error instanceof Error ? error.message : String(error)).slice(0, 200));
  process.exit(1);
});
