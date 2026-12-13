/**
 * Read-only: checks every rebalance chain entry against the chain (fase 8, "agregar una cadena requiere solo su
 * configuración y la verificación de sus contratos"). Sends contract addresses only.
 * Usage: tsx src/server/scripts/verify-rebalance-chains.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createPublicClient, http, parseAbi, type Address } from "viem";

import { listRebalanceChains, verifyRebalanceChain } from "@/chains/rebalance";
import { alchemyRpcUrl } from "@/server/providers/alchemy/rpc";

function loadLocalEnvFile() {
  const path = resolve(process.cwd(), ".env.local");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    if (!process.env[key]) process.env[key] = trimmed.slice(index + 1).trim().replace(/^['"]|['"]$/g, "");
  }
}

const abi = parseAbi([
  "function factory() view returns (address)",
  "function factoryRegistry() view returns (address)",
  "function FACTORY_REGISTRY() view returns (address)",
  "function WETH() view returns (address)",
]);

async function main() {
  loadLocalEnvFile();
  const env = { ALCHEMY_BASE_RPC_URL: process.env.ALCHEMY_BASE_RPC_URL ?? "", ALCHEMY_API_KEY: process.env.ALCHEMY_API_KEY ?? "" };
  let failed = false;
  for (const chain of listRebalanceChains()) {
    const client = createPublicClient({ transport: http(alchemyRpcUrl(chain.chainId, env)) });
    const read = (address: string, functionName: "factory" | "factoryRegistry" | "FACTORY_REGISTRY" | "WETH") =>
      client.readContract({ address: address as Address, abi, functionName }) as Promise<string>;
    const result = await verifyRebalanceChain(chain, {
      code: async (address) => ((await client.getCode({ address: address as Address })) ?? "0x") !== "0x",
      positionManagerFactory: (address) => read(address, "factory"),
      metaquoterRegistry: (address) => read(address, "factoryRegistry"),
      metarouterRegistry: (address) => read(address, "FACTORY_REGISTRY"),
      metarouterWeth: (address) => read(address, "WETH"),
    });
    failed ||= !result.ok;
    console.log(`${chain.chainId}: ${result.ok ? "ok" : `failed ${result.failures.join(", ")}`}`);
  }
  process.exitCode = failed ? 1 : 0;
}

void main();
