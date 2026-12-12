/**
 * Test support: the real Metarouter transactions of one wallet as the engine
 * sees them (normalized and decoded with the bundled ABIs only). The fixtures
 * carry no timestamp, so a SYNTHETIC one is derived from the block number to
 * keep their real order.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { normalizeLog } from "@/server/history-source/normalize";

import type { RawFixtureLog } from "./migrationFixtureTx";
import { withBundledAbis } from "./bundledAbis";
import { registry } from "./syntheticMetarouterTx";

export const METAROUTER_FIXTURE_WALLET = "0xb4cdced602d0cf229996dd2055147e145e0f7a10";

export type MetarouterFixtureName =
  "mint-a" | "mint-b" | "swap" | "withdraw" | "basic-add-liquidity" | "basic-add-and-stake"
  | "bridge-out" | "bridge-return-delivery" | "ethereum-bridge-in" | "ethereum-bridge-out" | "increase" | "relay-join";

export type RawMetarouterFixture = {
  /** Absent in the Base fixtures written before the multichain phase. */
  chainId?: number;
  hash: `0x${string}`;
  from: string;
  to: string;
  input: `0x${string}`;
  value: string;
  blockNumber: number;
  logs: RawFixtureLog[];
};

export const metarouterFixture = (name: MetarouterFixtureName) => JSON.parse(readFileSync(
  resolve(process.cwd(), "src/server/protocols/aero/__fixtures__", `metarouter-${name}.json`),
  "utf8",
)) as RawMetarouterFixture;

export const syntheticTimestamp = (blockNumber: number) =>
  new Date(Date.UTC(2026, 11, 6) + (blockNumber - 66_900_000) * 2000).toISOString();

export function metarouterTx(name: MetarouterFixtureName): MoralisDecodedTransaction {
  const fixture = metarouterFixture(name);
  return decodeTransactionLogs({
    hash: fixture.hash,
    from_address: fixture.from,
    to_address: fixture.to,
    value: fixture.value,
    input: fixture.input,
    receipt_status: "1",
    block_timestamp: syntheticTimestamp(fixture.blockNumber),
    block_number: String(fixture.blockNumber),
    transaction_index: "0",
    logs: fixture.logs.map((log) => normalizeLog({
      transactionHash: fixture.hash,
      logIndex: BigInt(log.logIndex),
      address: log.address,
      data: log.data,
      topics: log.topics,
    })),
  }, fixture.chainId && fixture.chainId !== 8453 ? withBundledAbis(fixture.chainId, new Map()) : registry());
}
