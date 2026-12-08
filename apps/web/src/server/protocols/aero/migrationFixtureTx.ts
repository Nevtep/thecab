/**
 * Test support: the real migration fixtures as the engine sees them (normalized
 * and decoded). Legacy contract ABIs come from the repository artifacts, which in
 * production are stored in the ABI table.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { normalizeLog } from "@/server/history-source/normalize";
import { withBundledAbis } from "@/server/protocols/aero/bundledAbis";

export const MIGRATION_WALLET = "0xb4cdced602d0cf229996dd2055147e145e0f7a10";

const LEGACY_CONTRACTS = [
  "0x827922686190790b37229fd06084350e74485b72",
  "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4",
] as const;

export type MigrationFixtureName = "migration-deposit-venft" | "migration-deposit-liquid" | "migration-slipstream-lp";

export type RawFixtureLog = { logIndex: number; address: string; topics: string[]; data: string };

const readJson = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;

export function migrationRegistry() {
  const stored = new Map<Address, AbiRegistryEntry>(LEGACY_CONTRACTS.map((address) => {
    const artifact = readJson<{ abi: unknown[] }>(
      resolve(process.cwd(), "../../docs/api-research/abis/base-8453", `${address}.json`),
    );
    return [address as Address, { chainId: 8453, address, expectedKind: "observed-contract", abi: artifact.abi } as unknown as AbiRegistryEntry];
  }));
  return withBundledAbis(8453, stored);
}

/** `to` and `input` let a test replay the same receipt through another entry point; `logs` filters or extends it. */
export function migrationTx(name: MigrationFixtureName, overrides: {
  to?: string;
  input?: string;
  logs?: (logs: RawFixtureLog[]) => RawFixtureLog[];
} = {}): MoralisDecodedTransaction {
  const fixture = readJson<{ hash: string; from: string; to: string; input: string; value: string; blockNumber: number; logs: RawFixtureLog[] }>(
    resolve(process.cwd(), "src/server/protocols/aero/__fixtures__", `${name}.json`),
  );
  const logs = overrides.logs ? overrides.logs(fixture.logs) : fixture.logs;
  return decodeTransactionLogs({
    hash: fixture.hash,
    from_address: fixture.from,
    to_address: overrides.to ?? fixture.to,
    value: fixture.value,
    input: overrides.input ?? fixture.input,
    receipt_status: "1",
    block_timestamp: "2026-10-22T17:20:00.000Z",
    block_number: String(fixture.blockNumber),
    transaction_index: "0",
    logs: logs.map((log) => normalizeLog({
      transactionHash: fixture.hash,
      logIndex: BigInt(log.logIndex),
      address: log.address,
      data: log.data,
      topics: log.topics,
    })),
  }, migrationRegistry());
}
