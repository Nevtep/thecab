/**
 * Which transactions and contracts need the Aero catalog, and the registry lookup
 * extended with the pools and gauges a worker found in it
 * (protocols/aero/catalog.ts). Pure: nothing is read here.
 */
import { toFunctionSelector, type Hex } from "viem";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { aeroFactoryRegistry, type AeroBasicFacts } from "@/server/protocols/aero/catalog";
import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";
import { lookupProtocolContract } from "@/server/protocols/registry";

const selectorsOf = (...signatures: string[]) => new Set<string>(signatures.map((signature) => toFunctionSelector(`function ${signature}`)));
export const CLAIM_FEES_SELECTORS = selectorsOf("claimFees(address)", "claimFees(address,address)");
const V2_CLAIM_SELECTOR = toFunctionSelector("function claimEmissions(address,address)");
const EXECUTE_SELECTOR = "0x3593564c";
const SHARE_TOKEN_SELECTORS = selectorsOf("transfer(address,uint256)", "transferFrom(address,address,uint256)", "approve(address,uint256)");

/** A registry contract, or a pool or gauge of the Aero catalog. */
export function lookupAeroContract(chainId: number, address: string | null | undefined, facts: AeroBasicFacts) {
  const listed = lookupProtocolContract(chainId, address);
  if (listed) return listed;
  const candidate = address?.toLowerCase() ?? "";
  const role = facts.catalog.gauges.has(candidate) ? "gauge" as const
    : facts.pools.has(candidate) ? "basic_pool" as const
      : facts.catalog.pools.has(candidate) ? "pool" as const : null;
  return role ? { address: candidate, role, protocolVersion: "aero" as const } : null;
}

/**
 * A pool is the ERC-20 of its own shares: moving or approving them is a token
 * call like any other, not an Aero operation.
 */
export function isPoolShareTokenCall(tx: MoralisDecodedTransaction, facts: AeroBasicFacts) {
  return facts.catalog.pools.has(tx.to_address?.toLowerCase() ?? "")
    && SHARE_TOKEN_SELECTORS.has((tx.input ?? "0x").slice(0, 10).toLowerCase() as Hex);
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

/**
 * Whether classifying this transaction can depend on the catalog: a successful
 * contract call made once the registry existed.
 */
export function mayInvolveAeroContracts(chainId: number, tx: MoralisDecodedTransaction) {
  const registry = aeroFactoryRegistry(chainId);
  return Boolean(registry) && tx.receipt_status === "1" && (tx.input ?? "0x").length >= 10
    && (!tx.block_number || Number(tx.block_number) >= registry!.firstObservedBlock!);
}

/** The contracts the wallet itself called, directly or through a router command. */
export function aeroTouchedContracts(input: { tx: MoralisDecodedTransaction; walletAddress: Address; chainId: number }): string[] {
  const { tx } = input;
  const target = tx.to_address?.toLowerCase();
  if (!target || !mayInvolveAeroContracts(input.chainId, tx)
    || tx.from_address?.toLowerCase() !== input.walletAddress.toLowerCase()) return [];
  const data = (tx.input ?? "0x") as Hex;
  if (lookupProtocolContract(input.chainId, target)?.role !== "metarouter" || data.slice(0, 10).toLowerCase() !== EXECUTE_SELECTOR) {
    return [target];
  }
  const decoded = decodeMetarouterExecute(data);
  const operations = decoded.status === "decoded" ? flattenMetarouterOperations(decoded.operations) : [];
  // A liquidity removal names its pool inside `params`.
  return operations.flatMap((operation) => [
    operation.args?.gauge, operation.args?.pool, (operation.args?.params as { pool?: unknown } | undefined)?.pool,
  ]
    .filter((address): address is string => typeof address === "string")
    .map((address) => address.toLowerCase()));
}
