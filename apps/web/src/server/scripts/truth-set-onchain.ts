/**
 * F0-T5: read-only on-chain truth set at a fixed block, independent of the engine.
 * Usage: tsx src/server/scripts/truth-set-onchain.ts <wallet> [outFile]
 * Never prints RPC URLs or keys.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { createPublicClient, http, parseAbi, type Address, type Hex } from "viem";

import { getHistorySource } from "@/server/history-source";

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

const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const NFT = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function tokenOfOwnerByIndex(address,uint256) view returns (uint256)",
]);
const CL_POSITIONS = parseAbi([
  "function positions(uint256) view returns (uint96 nonce,address operator,address token0,address token1,int24 tickSpacing,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256 feeGrowthInside0LastX128,uint256 feeGrowthInside1LastX128,uint128 tokensOwed0,uint128 tokensOwed1)",
]);
const VE_LEGACY = parseAbi(["function locked(uint256) view returns (int128 amount,uint256 end,bool isPermanent)"]);

const TOKENS: Record<string, Address> = {
  AERO_new: "0x3f5bF3EdAc59d650D8fDf9657a71F2f904A3a4Ee",
  AERO_legacy: "0x940181a94A35A4569E4529A3CDfB74e38FD98631",
  USDC: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  WETH: "0x4200000000000000000000000000000000000006",
  cbBTC: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
};
const NFT_CONTRACTS: Record<string, { address: Address; kind: "npm" | "ve"; version: "aerodrome" | "aero" }> = {
  npm_legacy: { address: "0x827922686190790b37229fd06084350E74485b72", kind: "npm", version: "aerodrome" },
  npm_new: { address: "0x4857DB576eE0e45F10525eC59527BfD10beeC60b", kind: "npm", version: "aero" },
  ve_legacy: { address: "0xeBf418Fe2512e7E6bd9b87a8F0f294aCDC67e6B4", kind: "ve", version: "aerodrome" },
  ve_new: { address: "0xBF7977E1521e9a3032bf7243Ee4712f311f13915", kind: "ve", version: "aero" },
};
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const bigintJson = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
const errMsg = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0].slice(0, 120) : "error");

async function main() {
  loadLocalEnvFile();
  const [walletArg, outFile] = process.argv.slice(2);
  if (!/^0x[a-fA-F0-9]{40}$/.test(walletArg ?? "")) throw new Error("usage: <wallet> [outFile]");
  const wallet = walletArg.toLowerCase() as Address;
  const client = createPublicClient({ transport: http(process.env.ALCHEMY_BASE_RPC_URL) });
  const blockNumber = (await client.getBlockNumber()) - 5n;
  const block = await client.getBlock({ blockNumber });

  const balances: Record<string, string> = { ETH: (await client.getBalance({ address: wallet, blockNumber })).toString() };
  for (const [symbol, address] of Object.entries(TOKENS)) {
    try {
      balances[symbol] = String(await client.readContract({ address, abi: ERC20, functionName: "balanceOf", args: [wallet], blockNumber }));
    } catch (e) { balances[symbol] = `unavailable: ${errMsg(e)}`; }
  }

  const nfts: Record<string, unknown> = {};
  for (const [name, contract] of Object.entries(NFT_CONTRACTS)) {
    try {
      const count = (await client.readContract({ address: contract.address, abi: NFT, functionName: "balanceOf", args: [wallet], blockNumber })) as bigint;
      const items: unknown[] = [];
      for (let i = 0n; i < count; i += 1n) {
        const tokenId = (await client.readContract({ address: contract.address, abi: NFT, functionName: "tokenOfOwnerByIndex", args: [wallet, i], blockNumber })) as bigint;
        let detail: unknown = null;
        try {
          detail = contract.kind === "npm"
            ? await client.readContract({ address: contract.address, abi: CL_POSITIONS, functionName: "positions", args: [tokenId], blockNumber })
            : contract.version === "aerodrome"
              ? await client.readContract({ address: contract.address, abi: VE_LEGACY, functionName: "locked", args: [tokenId], blockNumber })
              : "detail_abi_unverified";
        } catch (e) { detail = `unavailable: ${errMsg(e)}`; }
        items.push({ tokenId, detail });
      }
      nfts[name] = { address: contract.address, version: contract.version, walletBalance: count, items };
    } catch (e) { nfts[name] = { address: contract.address, error: errMsg(e) }; }
  }

  // Representative txs: one per distinct 4-byte selector, receipts read directly from the node.
  const source = getHistorySource();
  const bySelector = new Map<string, Awaited<ReturnType<typeof source.fetchPage>>["result"][number]>();
  let cursor: string | null = null;
  for (let i = 0; i < 20; i += 1) {
    const page = await source.fetchPage({ chainId: 8453, walletAddress: wallet, cursor });
    for (const tx of page.result) {
      const selector = (tx.input ?? "0x").slice(0, 10);
      if (tx.from_address === wallet && tx.receipt_status === "1" && !bySelector.has(selector)) bySelector.set(selector, tx);
    }
    cursor = page.cursor;
    if (!cursor) break;
  }
  const picked = [...bySelector.values()].sort((a, b) => (b.logs?.length ?? 0) - (a.logs?.length ?? 0)).slice(0, 15);
  const transactions = [];
  for (const tx of picked) {
    const receipt = await client.getTransactionReceipt({ hash: tx.hash as Hex });
    const deltas: Record<string, bigint> = {};
    const nftMoves: Array<{ contract: string; tokenId: string; direction: string }> = [];
    for (const log of receipt.logs) {
      if (log.topics[0] !== TRANSFER_TOPIC || !log.topics[1] || !log.topics[2]) continue;
      const from = `0x${log.topics[1].slice(-40)}`;
      const to = `0x${log.topics[2].slice(-40)}`;
      if (from !== wallet && to !== wallet) continue;
      // A wallet-to-wallet transfer changes no balance and moves no holding.
      if (from === to) continue;
      const direction = to === wallet ? "in" : "out";
      if (log.topics[3]) { nftMoves.push({ contract: log.address.toLowerCase(), tokenId: BigInt(log.topics[3]).toString(), direction }); continue; }
      const amount = BigInt(log.data);
      deltas[log.address.toLowerCase()] = (deltas[log.address.toLowerCase()] ?? 0n) + (direction === "in" ? amount : -amount);
    }
    transactions.push({
      hash: tx.hash,
      blockNumber: String(receipt.blockNumber),
      selector: (tx.input ?? "0x").slice(0, 10),
      to: tx.to_address,
      status: receipt.status,
      gasUsed: receipt.gasUsed,
      erc20NetDeltaRaw: deltas,
      nftMoves,
      note: "Receipt-derived (node, not engine, not HyperSync); native ETH value moved by the tx excluded.",
    });
  }

  const result = {
    wallet,
    capturedAtBlock: blockNumber,
    blockTimestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
    source: "Base RPC (Alchemy) eth_call/receipts at the fixed block",
    caveats: [
      "NFTs staked in gauges are held by the gauge contract, so wallet balanceOf does not include them; gauge stakes need gauge ABIs (unverified, F2-T0).",
      "slot0/earned are not captured: new CLGauges are unverified contracts.",
      "ve_new position detail is not read: ABI unverified.",
    ],
    balances,
    nfts,
    transactions,
  };
  const text = JSON.stringify(result, bigintJson, 2);
  if (outFile) writeFileSync(outFile, `${text}\n`);
  else console.log(text);
}

main().catch((error) => { console.error(errMsg(error)); process.exit(1); });
