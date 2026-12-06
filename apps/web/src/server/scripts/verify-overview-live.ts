/**
 * Read-only check of the Moralis-free Overview inputs for one wallet:
 * wallet tokens (Alchemy) + current protocol positions (live reads). Prints a compact summary.
 * Usage: tsx src/server/scripts/verify-overview-live.ts <wallet>
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

for (const line of existsSync(resolve(process.cwd(), ".env.local")) ? readFileSync(resolve(process.cwd(), ".env.local"), "utf8").split(/\r?\n/) : []) {
  const t = line.trim();
  const i = t.indexOf("=");
  if (!t || t.startsWith("#") || i <= 0) continue;
  const key = t.slice(0, i).trim();
  if (!process.env[key]) process.env[key] = t.slice(i + 1).trim().replace(/^['"]|['"]$/g, "");
}

async function main() {
  const wallet = process.env.WALLET_ADDRESS ?? process.argv[2];
  if (!wallet) throw new Error("usage: tsx src/server/scripts/verify-overview-live.ts <wallet>");
  const { getAlchemyWalletTokens } = await import("@/server/providers/alchemy/getWalletTokens");
  const { detectProtocolPositions } = await import("@/server/protocol-positions/detectProtocolPositions");
  const tokens = await getAlchemyWalletTokens(wallet, 8453);
  const positions = await detectProtocolPositions({ walletAddress: wallet, chainId: 8453, walletTokens: tokens.result as never });
  console.log(JSON.stringify({
    tokenCount: tokens.result.length,
    truncated: tokens.truncated,
    namedTokens: tokens.result.filter((t) => t.symbol).slice(0, 8).map((t) => `${t.symbol}:${t.balance_formatted}`),
    block: { source: positions.block.source, coverage: positions.block.coverageStatus, reasons: positions.block.coverageReasonCodes, summary: positions.block.summary },
    liveReadAgeSeconds: positions.liveReadAgeSeconds,
    rows: positions.block.rows.map((r) => ({ id: r.tokenId, family: r.family, status: r.status, label: r.label, usd: r.valueUsd, a0: r.primaryTokenAmount, a1: r.secondaryTokenAmount, inRange: r.metadata.isInRange })),
  }, null, 1));
  process.exit(0);
}
main().catch((e) => { console.error(String(e).slice(0, 400)); process.exit(1); });
