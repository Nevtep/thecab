/**
 * Read-only: compares the configured HistorySource output with a stored Moralis fixture.
 * Usage: tsx src/server/scripts/verify-history-source.ts <wallet> <fixtureDir> [maxPages]
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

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

async function main() {
  loadLocalEnvFile();
  const [wallet, fixtureDir, maxPagesArg] = process.argv.slice(2);
  if (!wallet || !fixtureDir) throw new Error("usage: <wallet> <fixtureDir> [maxPages]");
  const { getHistorySource } = await import("@/server/history-source");
  const source = getHistorySource();

  const fixture = new Map<string, Record<string, unknown>>();
  for (const file of readdirSync(fixtureDir).filter((f) => /^address-transactions-decoded-page\d+-response\.json$/.test(f))) {
    const json = JSON.parse(readFileSync(join(fixtureDir, file), "utf8"));
    for (const tx of (json.result ?? json) as Array<Record<string, unknown>>) fixture.set(String(tx.hash).toLowerCase(), tx);
  }

  const got = new Map<string, Record<string, unknown>>();
  let cursor: string | null = null;
  const maxPages = Number(maxPagesArg ?? 50);
  for (let i = 0; i < maxPages; i += 1) {
    const page = await source.fetchPage({ chainId: 8453, walletAddress: wallet, cursor });
    for (const tx of page.result) got.set(String(tx.hash).toLowerCase(), tx as unknown as Record<string, unknown>);
    cursor = page.cursor;
    if (!cursor) break;
  }

  const diffs = { status: 0, timestamp: 0, fee: 0, logCount: 0, internal: 0, value: 0, missing: 0 };
  const samples: string[] = [];
  for (const [hash, expected] of fixture) {
    const actual = got.get(hash);
    if (!actual) { diffs.missing += 1; continue; }
    const note = (key: keyof typeof diffs, detail: string) => { diffs[key] += 1; if (samples.length < 8) samples.push(`${key} ${hash.slice(0, 12)} ${detail}`); };
    if (expected.receipt_status !== actual.receipt_status) note("status", `${expected.receipt_status} vs ${actual.receipt_status}`);
    if (expected.block_timestamp !== actual.block_timestamp) note("timestamp", `${expected.block_timestamp} vs ${actual.block_timestamp}`);
    if (expected.transaction_fee !== actual.transaction_fee) note("fee", `${expected.transaction_fee} vs ${actual.transaction_fee}`);
    if (expected.value !== actual.value) note("value", `${expected.value} vs ${actual.value}`);
    const el = ((expected.logs as unknown[]) ?? []).length;
    const al = ((actual.logs as unknown[]) ?? []).length;
    if (el !== al) note("logCount", `${el} vs ${al}`);
    const sum = (list: unknown) => ((list as Array<{ value?: string }>) ?? []).reduce((acc, i) => acc + BigInt(i.value ?? "0"), 0n).toString();
    if (sum(expected.internal_transactions) !== sum(actual.internal_transactions)) note("internal", `${sum(expected.internal_transactions)} vs ${sum(actual.internal_transactions)}`);
  }
  console.log(JSON.stringify({ fixtureTxs: fixture.size, sourceTxs: got.size, diffs, samples }, null, 2));
}

main().catch((error) => { console.error((error instanceof Error ? error.message : String(error)).slice(0, 300)); process.exit(1); });
