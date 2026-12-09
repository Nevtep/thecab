/**
 * Spike (Aero F0): HyperSync logs-per-tx coverage and Base traces availability.
 * Read-only. Usage: tsx src/server/scripts/spike-hypersync-logs.ts <wallet> <fromBlock> <toBlock>
 */
import { existsSync, readFileSync } from "node:fs";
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

type Chunk = { logs?: Array<Record<string, unknown>>; traces?: Array<Record<string, unknown>>; transactions?: Array<Record<string, unknown>> };

async function post(token: string, body: Record<string, unknown>) {
  const response = await fetch("https://base.hypersync.xyz/query", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) return { error: `${response.status} ${text.replace(token, "<token>").slice(0, 120)}` };
  return { json: JSON.parse(text) as { data?: Chunk[]; next_block?: number; archive_height?: number } };
}

async function main() {
  loadLocalEnvFile();
  const [wallet, from, to] = process.argv.slice(2);
  const token = process.env.ENVIO_API_TOKEN ?? "";
  if (!/^0x[a-fA-F0-9]{40}$/.test(wallet ?? "") || !token) throw new Error("usage: <wallet> <fromBlock> <toBlock>; ENVIO_API_TOKEN required");

  const logsByTx = new Map<string, number>();
  let cursor = Number(from);
  const end = Number(to);
  for (let i = 0; i < 100 && cursor <= end; i += 1) {
    const result = await post(token, {
      from_block: cursor,
      to_block: end + 1,
      join_mode: "JoinAll",
      transactions: [{ from: [wallet] }, { to: [wallet] }],
      field_selection: { log: ["transaction_hash", "log_index"], transaction: ["hash"] },
    });
    if (!result.json) { console.log(JSON.stringify({ stage: "logs", error: result.error })); return; }
    for (const chunk of result.json.data ?? []) {
      for (const log of chunk.logs ?? []) {
        const hash = String(log.transaction_hash).toLowerCase();
        logsByTx.set(hash, (logsByTx.get(hash) ?? 0) + 1);
      }
    }
    const next = result.json.next_block ?? end + 1;
    if (next <= cursor) break;
    cursor = next;
  }

  const expected: Record<string, number> = { "0x97eb722d8c": 1, "0xa6e28d760e": 8, "0x57f6b1e214": 1, "0x668c3f48ab": 1 };
  const compare = Object.entries(expected).map(([prefix, alchemyLogs]) => {
    const hit = [...logsByTx.entries()].find(([hash]) => hash.startsWith(prefix));
    return { tx: prefix, alchemyReceiptLogs: alchemyLogs, hypersyncLogs: hit ? hit[1] : null };
  });

  const traces = await post(token, {
    from_block: Number(from),
    to_block: end + 1,
    traces: [{ from: [wallet] }, { to: [wallet] }],
    field_selection: { trace: ["transaction_hash", "from", "to", "value"] },
  });
  const traceCount = traces.json ? (traces.json.data ?? []).reduce((sum, chunk) => sum + (chunk.traces?.length ?? 0), 0) : null;

  console.log(JSON.stringify({ txsWithLogs: logsByTx.size, totalLogs: [...logsByTx.values()].reduce((a, b) => a + b, 0), compare, traceCountInRange: traceCount, traceError: traces.error ?? null }, null, 2));
}

main().catch((error) => { console.error((error instanceof Error ? error.message : String(error)).slice(0, 200)); process.exit(1); });
