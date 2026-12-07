/**
 * Which contracts of a transaction may be Aero basic pools or gauges, and the
 * registry lookup extended with the ones a worker verified
 * (protocols/aero/basicPools.ts). Pure: nothing is read here.
 */
import { toFunctionSelector, type Hex } from "viem";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
import { aeroFactoryRegistry, type AeroBasicFacts } from "@/server/protocols/aero/basicPools";
import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";
import { lookupProtocolContract } from "@/server/protocols/registry";

const selectorsOf = (...signatures: string[]) => new Set<string>(signatures.map((signature) => toFunctionSelector(`function ${signature}`)));
/** The selectors the new V2 gauge implementation carries in its bytecode. */
const GAUGE_SELECTORS = selectorsOf("deposit(uint256)", "withdraw(uint256)", "claimEmissions(address,address)");
export const CLAIM_FEES_SELECTORS = selectorsOf("claimFees(address)", "claimFees(address,address)");
const V2_CLAIM_SELECTOR = toFunctionSelector("function claimEmissions(address,address)");
const EXECUTE_SELECTOR = "0x3593564c";

/** A registry contract, or a basic pool or gauge verified on chain. */
export function lookupAeroContract(chainId: number, address: string | null | undefined, facts: AeroBasicFacts) {
  const listed = lookupProtocolContract(chainId, address);
  if (listed) return listed;
  const candidate = address?.toLowerCase() ?? "";
  const role = facts.gauges.has(candidate) ? "gauge" as const : facts.pools.has(candidate) ? "basic_pool" as const : null;
  return role ? { address: candidate, role, protocolVersion: "aero" as const } : null;
}

/**
 * Whether a V2 `claimEmissions` call names only the wallet. The gauge is not
 * source verified, so both arguments must be the wallet. Other calls say yes.
 */
export function claimsForWalletOnly(data: string | null | undefined, wallet: string) {
  const input = (data ?? "0x").toLowerCase();
  if (input.slice(0, 10) !== V2_CLAIM_SELECTOR) return true;
  const word = wallet.toLowerCase().slice(2).padStart(64, "0");
  return input === `${V2_CLAIM_SELECTOR}${word}${word}`;
}

/** Addresses whose on-chain verification the classification of this transaction depends on. */
export function aeroBasicCandidates(input: {
  tx: MoralisDecodedTransaction;
  walletAddress: Address;
  chainId: number;
}) {
  const none = { pools: [] as string[], gauges: [] as string[] };
  const { tx } = input;
  const wallet = input.walletAddress.toLowerCase();
  const registry = aeroFactoryRegistry(input.chainId);
  if (!registry || tx.receipt_status !== "1" || tx.from_address?.toLowerCase() !== wallet) return none;
  if (tx.block_number && Number(tx.block_number) < (registry.firstObservedBlock ?? 0)) return none;
  const target = tx.to_address?.toLowerCase();
  if (!target) return none;
  const data = (tx.input ?? "0x") as Hex;
  const selector = data.slice(0, 10).toLowerCase();
  const role = lookupProtocolContract(input.chainId, target)?.role ?? null;
  let movements: ReturnType<typeof extractCanonicalMovements> | null = null;
  /** A gauge that moved a position NFT is a CL gauge. */
  const movesNft = (address: string) => (movements ??= extractCanonicalMovements({ walletAddress: wallet, transaction: tx }))
    .some((movement) => movement.assetType === "erc721" && (movement.fromAddress === address || movement.toAddress === address));

  if (role === "metarouter" && selector === EXECUTE_SELECTOR) {
    const decoded = decodeMetarouterExecute(data);
    const operations = decoded.status === "decoded" ? flattenMetarouterOperations(decoded.operations) : [];
    const pools: string[] = [];
    const gauges: string[] = [];
    for (const operation of operations) {
      if (!operation.args) continue;
      const gauge = String(operation.args.gauge).toLowerCase();
      if (operation.name === "CLAIM_V2_POOL_FEES") pools.push(String(operation.args.pool).toLowerCase());
      if ((operation.name === "STAKE_GAUGE" || operation.name === "UNSTAKE_GAUGE") && !movesNft(gauge)) gauges.push(gauge);
      // Only CL claims name token ids.
      if (operation.name === "CLAIM_GAUGE_REWARDS" && (operation.args.tokenIds as readonly unknown[]).length === 0) gauges.push(gauge);
    }
    return { pools, gauges };
  }
  return {
    pools: CLAIM_FEES_SELECTORS.has(selector) && (!role || role === "basic_pool") ? [target] : [],
    gauges: GAUGE_SELECTORS.has(selector) && (!role || role === "gauge") && !movesNft(target) ? [target] : [],
  };
}
