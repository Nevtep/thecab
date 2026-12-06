/**
 * Read-only: live CL positions for wallets at a pinned block.
 * Usage: tsx src/server/scripts/verify-live-positions.ts <wallet> [<wallet>...]
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";


function loadLocalEnvFile() {
  const p = resolve(process.cwd(), ".env.local");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    if (!process.env[k]) process.env[k] = t.slice(i + 1).trim().replace(/^['"]|['"]$/g, "");
  }
}


async function main() {
  loadLocalEnvFile();
  const { readLatestBlockNumber } = await import("@/server/live/multicall");
  const { readLivePositions } = await import("@/server/live/positions");
  const { readLiveLocks } = await import("@/server/live/locks");
  const block = await readLatestBlockNumber(8453);
  for (const wallet of process.argv.slice(2)) {
    const result = await readLivePositions({ chainId: 8453, walletAddress: wallet, block });
    const rows = [];
    for (const p of result.positions) {
      const collectCheck = p.pendingFees ? `fees=${p.pendingFees.amount0}/${p.pendingFees.amount1}` : null;
      rows.push({ version: p.protocolVersion, tokenId: p.tokenId, custody: p.custody, inRange: p.inRange, closed: p.closed, amount0: p.amount0, amount1: p.amount1, pendingEmissionsRaw: p.pendingEmissionsRaw, collectCheck, reasons: p.reasonCodes });
    }
    const locks = await readLiveLocks({ chainId: 8453, walletAddress: wallet, block });
    console.log(JSON.stringify({ wallet, block: String(block), coverage: result.coverage, reasonCodes: result.reasonCodes, positions: rows, locks }, null, 1));
  }
}
main().catch((e) => { console.error(String(e).slice(0, 300)); process.exit(1); });
