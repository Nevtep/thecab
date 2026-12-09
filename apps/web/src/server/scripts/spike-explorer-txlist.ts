/**
 * Spike (Aero F0): does the configured Etherscan/Basescan key serve `txlist` for Base?
 * Read-only. Prints counts only; never prints the key or request URLs.
 *
 * Usage: tsx src/server/scripts/spike-explorer-txlist.ts <wallet> <outFile>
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

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function call(base: string, params: Record<string, string>, apiKey: string) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("apikey", apiKey);
  const response = await fetch(url);
  const text = await response.text();
  try {
    return { http: response.status, json: JSON.parse(text) as { status?: string; message?: string; result?: unknown } };
  } catch {
    return { http: response.status, json: { status: "?", message: text.slice(0, 80), result: null } };
  }
}

async function main() {
  loadLocalEnvFile();
  const [wallet, outFile] = process.argv.slice(2);
  const apiKey = process.env.ETHERSCAN_API_KEY ?? process.env.BASESCAN_API_KEY ?? "";
  if (!/^0x[a-fA-F0-9]{40}$/.test(wallet ?? "") || !outFile || !apiKey) {
    throw new Error("usage: spike-explorer-txlist.ts <wallet> <outFile>; an Etherscan/Basescan key must be configured");
  }

  const report: Record<string, unknown> = {};
  for (const [label, base, extra] of [
    ["v2_etherscan_chain8453", "https://api.etherscan.io/v2/api", { chainid: "8453" }],
    ["v1_basescan_legacy", "https://api.basescan.org/api", {}],
  ] as const) {
    const first = await call(base, { ...extra, module: "account", action: "txlist", address: wallet, startblock: "0", endblock: "99999999", page: "1", offset: "5", sort: "asc" }, apiKey);
    report[label] = {
      http: first.http,
      status: first.json.status,
      message: String(first.json.message ?? "").slice(0, 80),
      sample: Array.isArray(first.json.result) ? first.json.result.length : String(first.json.result ?? "").slice(0, 120).replace(apiKey, "<key>"),
    };
  }

  const hashes: Record<string, number> = {};
  let ok = false;
  if ((report.v2_etherscan_chain8453 as { status?: string }).status === "1") {
    ok = true;
    for (let page = 1; page <= 50; page += 1) {
      const response = await call("https://api.etherscan.io/v2/api", {
        chainid: "8453", module: "account", action: "txlist", address: wallet,
        startblock: "0", endblock: "99999999", page: String(page), offset: "1000", sort: "asc",
      }, apiKey);
      if (!Array.isArray(response.json.result) || response.json.result.length === 0) break;
      for (const tx of response.json.result as Array<{ hash: string; blockNumber: string }>) {
        hashes[tx.hash.toLowerCase()] = Number(tx.blockNumber);
      }
      if (response.json.result.length < 1000) break;
      await sleep(400);
    }
  }

  if (ok) writeFileSync(outFile, JSON.stringify(hashes));
  console.log(JSON.stringify({ report, txCount: ok ? Object.keys(hashes).length : null }, null, 2));
}

main().catch((error) => {
  console.error((error instanceof Error ? error.message : String(error)).slice(0, 200));
  process.exit(1);
});
